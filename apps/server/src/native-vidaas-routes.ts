import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import { Schema } from "effect";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { AppError } from "@pluma/shared/errors";
import { encodeQrMatrix } from "@pluma/shared/qr-svg";
import {
  prepareClinicalSigningInput,
  clinicalSigningAuthorization,
  clinicalSigningPoll,
  type SigningSourceKind,
  type ClinicalSigningProvider,
} from "@pluma/contracts/patient-document";
import {
  readVaultSession,
  readLocalAuthState,
  bindVerifiedSigningIdentity,
} from "@pluma/server-runtime/native-auth";
import type { NativeClinicalRepository } from "@pluma/server-runtime/native-clinical";
import { finishRemotePades, type RemoteSigningAttempt } from "@pluma/vault-crypto/remote-signing";
import { BirdIdSigningAttempt } from "@pluma/vault-crypto/birdid";
import { VidaasSigningAttempt } from "@pluma/vault-crypto/vidaas";
import type {
  CertificationBox,
  ClinicalPdfPart,
  ClinicalPdfOptions,
  prepareClinicalPdf,
  extractExternalClinicalPdfSignature,
} from "@pluma/vault-crypto/clinical-pdf";
import {
  createPadesCms,
  icpCertificateCpf,
  verifySerproDetached,
  verifyExternalClinicalPades,
} from "@pluma/vault-crypto/pades-cms";
import { discoverIcpTrust } from "@pluma/vault-crypto/icp-trust";
import {
  listWindowsCertificates,
  WindowsSigningError,
  signWindowsAttributes,
  windowsSigningAvailable,
} from "./native-windows-signing";
import {
  a1Available,
  pkcs11Available,
  unlockA1,
  unlockA1File,
  unlockPkcs11,
} from "./native-local-certificate";
import type { NativeClinicalRunner } from "./native-clinical-routes";
import { readRemoteSigningConfiguration, type VidaasConfiguration } from "./native-vidaas-config";
import { archiveSigningEvidence } from "./native-signing-evidence";
import { unsignedDocumentFooter } from "@pluma/contracts/settings";

// Keep the PDF font tables out of startup and unrelated AOT entry points.
const loadClinicalPdf = () => import("@pluma/vault-crypto/clinical-pdf");
type Prepared = Awaited<ReturnType<typeof prepareClinicalPdf>>;
function authority(r: NativeClinicalRepository, c: Context, config: VidaasConfiguration | null) {
  const active = readVaultSession(r.context.vault, c.req.raw.headers);
  if (!active || active.user.id !== r.context.actor.id) throw new AppError("Sessão expirada.", 401);
  if (!roleHasPermission(active.user.role, "clinical:write"))
    throw new AppError("Permissão insuficiente.", 403);
  const vaultId = r.context.vault.vaultId,
    deviceId = r.context.vault.deviceId;
  const configuredIdentity = config?.physicians.find(
    (p) => p.vaultId === vaultId && p.userId === active.user.id,
  );
  const binding = configuredIdentity?.crm === active.user.crm ? configuredIdentity : undefined;
  const users = readLocalAuthState(r.context.vault).state.users;
  const localIdentity = users.find((user) => user.id === active.user.id)?.signingIdentity;
  const reservedCpfs = new Set([
    ...users.flatMap((user) =>
      user.id !== active.user.id && user.signingIdentity ? [user.signingIdentity.cpf] : [],
    ),
    ...(config?.physicians
      .filter((p) => p.vaultId === vaultId && p.userId !== active.user.id)
      .map((p) => p.cpf) ?? []),
  ]);
  return {
    crm: active.user.crm,
    localIdentity,
    sessionId: active.sessionId,
    userId: active.user.id,
    name: active.user.name,
    vaultId,
    deviceId,
    binding,
    configuredMismatch: Boolean(configuredIdentity && !binding),
    reservedCpfs,
    cloudEnrollment: Boolean(config?.selfEnrollment && !configuredIdentity && active.user.crm),
  };
}
function source(
  r: NativeClinicalRepository,
  kind: SigningSourceKind,
  id: string,
  updatedAt: string,
) {
  const record = r.context.require(kind, id);
  const entity = record.entity;
  if (entity.updatedAt !== updatedAt) throw new AppError("A versão do documento mudou.", 409);
  if (
    record.actor.id !== r.context.actor.id ||
    ("contentJson" in entity && entity.certification?.approvedByUserId !== r.context.actor.id)
  )
    throw new AppError("A versão deve estar aprovada pelo médico signatário.", 403);
  const consultation = kind === "consultation" ? r.encounters.signingSnapshot(id) : undefined;
  const patient = r.context.patient(entity.patientId);
  const existing = r.context
    .list("patientDocument", entity.patientId)
    .find(
      (d) =>
        d.entity.signedPdf?.sourceKind === kind &&
        d.entity.signedPdf.sourceId === id &&
        d.entity.signedPdf.sourceHead === record.revision.head,
    );
  if (existing) throw new AppError("Esta versão já possui um PDF assinado.", 409);
  return {
    patientId: entity.patientId,
    consultationId: "consultationId" in entity ? entity.consultationId : id,
    previousSignedPdfSha256: consultation?.previousSignedPdfSha256,
    previousSourceHead: consultation?.previousSourceHead,
    head: record.revision.head,
    patientHead: patient.revision.head,
  };
}
function sourceLines(
  r: NativeClinicalRepository,
  kind: SigningSourceKind,
  id: string,
  owner: Owner,
  letterheadId?: string,
): { lines: ClinicalPdfPart[]; options: ClinicalPdfOptions } {
  const entity = r.context.require(kind, id).entity;
  const patient = r.context.patient(entity.patientId);
  const settings = r.administration.settings();
  const defaults = r.letterheads.list().filter((item) => item.isDefault);
  const letterhead = letterheadId
    ? r.letterheads.get(letterheadId)
    : (defaults.find((item) => item.ownerUserId === owner.userId) ??
      defaults.find((item) => item.sharedWithClinic));
  const clinic = letterhead ?? settings;
  const footer = letterhead?.footerText ?? settings.documentFooter;
  const finish = (lines: ClinicalPdfPart[]) => ({
    lines: footer && footer !== unsignedDocumentFooter ? [...lines, "", footer] : lines,
    options: { logoDataUrl: letterhead?.logoDataUrl, marginMm: letterhead?.marginMm },
  });
  const header = [
    clinic.clinicName || "Pluma Health",
    ...(letterhead?.headerSubtitle ? [letterhead.headerSubtitle] : []),
    ...[clinic.clinicAddress, clinic.clinicPhone].filter(Boolean),
    "Paciente: " + patient.fullName,
    "CPF: " + patient.documentId,
    "Nascimento: " + patient.dateOfBirth,
    "Médico: " + owner.name + " - " + owner.crm,
    "Emissão: " + entity.createdAt,
    "Versão: " + entity.updatedAt,
    "",
  ];
  if ("richTextContentJson" in entity) {
    const snapshot = r.encounters.signingSnapshot(id);
    return finish([
      ...header,
      snapshot.previousSignedPdfSha256 ? "Adendo de atendimento" : "Atendimento concluído",
      entity.title,
      "Data do atendimento: " + entity.consultationDate,
      "Início: " + entity.startedAt,
      "Conclusão: " + entity.completedAt,
      "Identificador da revisão: " + snapshot.head,
      ...(snapshot.previousSignedPdfSha256
        ? [
            "PDF anterior (SHA-256): " + snapshot.previousSignedPdfSha256,
            "Revisão anterior: " + snapshot.previousSourceHead,
          ]
        : []),
      "",
      "Motivo: " + entity.reasonForEncounter,
      { richText: entity.richTextContentJson },
      "Avaliação: " + entity.assessment,
      "Conduta: " + entity.plan,
      ...r.context
        .list("patientDocument", entity.patientId)
        .filter(
          ({ entity: document }) =>
            document.consultationId === id &&
            document.signedPdf &&
            document.signedPdf.sourceKind !== "consultation",
        )
        .flatMap(({ entity: document }) => [
          "Documento vinculado: " + document.title,
          "SHA-256: " + document.signedPdf!.sha256,
        ]),
    ]);
  }
  if ("contentJson" in entity)
    return finish([...header, entity.title, "", { richText: entity.contentJson }]);
  if ("medications" in entity)
    return finish([
      ...header,
      "Prescrição",
      "",
      ...entity.medications.flatMap((m) => [
        m.medicationName,
        "Dose: " + m.dosage,
        "Via: " + m.route,
        "Frequência: " + m.frequency,
        "Duração: " + m.duration,
        "Quantidade: " + m.quantity,
        m.instructions,
        "",
      ]),
      entity.notes,
    ]);
  if ("requestedExams" in entity)
    return finish([
      ...header,
      "Solicitação de exames",
      "",
      ...entity.requestedExams,
      "",
      "Indicação clínica: " + entity.clinicalIndication,
      entity.notes,
    ]);
  return finish([
    ...header,
    "Atestado médico",
    "Tipo: " +
      (
        {
          attendance: "Comparecimento",
          medical_leave: "Afastamento",
          fitness: "Aptidão",
          other: "Outro",
        } as const
      )[entity.certificateType],
    "",
    entity.body,
    ...(entity.startDate ? ["Data inicial: " + entity.startDate] : []),
    ...(entity.durationDays !== null ? ["Duração (dias): " + entity.durationDays] : []),
  ]);
}
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const trustHash = (trust: VidaasConfiguration["trust"]) =>
  trust
    ? JSON.stringify([
        trust.roots.map(digest),
        trust.intermediates.map(digest),
        trust.crls.map(digest),
      ])
    : "";
// Compare OAuth metadata and credentials directly, independently of certificate-trust hashes.
function oauthMetadata(config: VidaasConfiguration | null): string {
  const oauth = config?.birdid ?? config?.safeid;
  return oauth
    ? JSON.stringify([oauth.provider ?? "birdid", oauth.clientId, oauth.callbackUri])
    : "";
}
function oauthSecret(config: VidaasConfiguration | null): Buffer | null {
  const oauth = config?.birdid ?? config?.safeid;
  return oauth ? Buffer.from(oauth.clientSecret, "utf8") : null;
}
function sameOAuthSecret(config: VidaasConfiguration | null, previous: Buffer | null): boolean {
  const current = oauthSecret(config);
  try {
    if (!current || !previous) return current === previous;
    return current.length === previous.length && timingSafeEqual(current, previous);
  } finally {
    current?.fill(0);
  }
}
type Snapshot = ReturnType<typeof source>;
type Owner = ReturnType<typeof authority>;
const isRemote = (mode: ClinicalSigningProvider) =>
  mode === "vidaas" || mode === "birdid" || mode === "safeid";
const sessionKey = (owner: Owner) =>
  JSON.stringify([owner.vaultId, owner.deviceId, owner.userId, owner.sessionId]);
function cloudEligible(owner: Owner): boolean {
  return Boolean(
    (owner.binding || owner.cloudEnrollment) &&
    owner.crm &&
    (!owner.localIdentity ||
      (owner.localIdentity.crm === owner.crm &&
        (!owner.binding || owner.localIdentity.cpf === owner.binding.cpf))),
  );
}
type Attempt = {
  id: string;
  owner: Owner;
  kind: SigningSourceKind;
  sourceId: string;
  updatedAt: string;
  snapshot: Snapshot;
  prepared: Prepared | null;
  provider: RemoteSigningAttempt | null;
  authorizationKind?: "redirect" | "qr";
  qrReady?: boolean;
  nextPoll?: number;
  phase: "preparing" | "prepared" | "authorizing" | "authorized" | "polling" | "signing";
  expires: number;
  timer: ReturnType<typeof setTimeout>;
  channel: string;
  callback: string;
  factory: VidaasConfiguration["createAttempt"];
  trustHash: string;
  oauthMetadata: string;
  oauthSecret: Buffer | null;
  mode: ClinicalSigningProvider;
  cpf: string;
  original: Buffer | null;
  sourceOrigin: "clinical_record" | "external_reviewed";
  aiAssistanceDisclosed?: boolean | undefined;
};

export type LocalSigningAdapter = {
  available: typeof windowsSigningAvailable;
  list: typeof listWindowsCertificates;
  sign: typeof signWindowsAttributes;
  trust: typeof discoverIcpTrust;
  a1?: { available: typeof a1Available; unlock: typeof unlockA1; unlockFile?: typeof unlockA1File };
  pkcs11?: {
    available: typeof pkcs11Available;
    unlock: typeof unlockPkcs11;
  };
};
export function registerNativeVidaasRoutes(
  app: Hono,
  run: NativeClinicalRunner,
  readConfig = readRemoteSigningConfiguration,
  isLocal: (c: Context) => boolean = () => false,
  local: LocalSigningAdapter = {
    available: windowsSigningAvailable,
    list: listWindowsCertificates,
    sign: signWindowsAttributes,
    trust: discoverIcpTrust,
    a1: { available: a1Available, unlock: unlockA1, unlockFile: unlockA1File },
    pkcs11: {
      available: pkcs11Available,
      unlock: unlockPkcs11,
    },
  },
  isExternalClient: (c: Context) => boolean = isLocal,
) {
  const externalEnabled = (c: Context) =>
    process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW !== "0" && isExternalClient(c);
  const getConfig = (mode: ClinicalSigningProvider = "vidaas", primary = readConfig("vidaas")) => {
    if (mode === "birdid" || mode === "safeid") {
      const config = readConfig(mode);
      return config?.[mode]
        ? {
            ...config,
            physicians: primary?.birdid || primary?.safeid ? [] : (primary?.physicians ?? []),
          }
        : null;
    }
    return primary?.birdid || primary?.safeid ? null : primary;
  };
  const attempts = new Map<string, Attempt>();
  const remove = (attempt: Attempt) => {
    attempts.delete(attempt.id);
    clearTimeout(attempt.timer);
    attempt.provider?.clear();
    attempt.prepared?.clear();
    attempt.original?.fill(0);
    attempt.oauthSecret?.fill(0);
    attempt.oauthSecret = null;
  };
  const check = (
    r: NativeClinicalRepository,
    c: Context,
    attempt: Attempt,
    config: VidaasConfiguration | null,
  ) => {
    const current = authority(r, c, config);
    const original = attempt.owner;
    if (
      current.sessionId !== original.sessionId ||
      current.vaultId !== original.vaultId ||
      current.deviceId !== original.deviceId ||
      current.userId !== original.userId
    )
      throw new AppError("Operação não encontrada.", 404);
    if (!attempts.has(attempt.id) || Date.now() >= attempt.expires)
      throw new AppError("Autorização expirada.", 409);
    if (
      isRemote(attempt.mode) &&
      (!config ||
        config.channel !== attempt.channel ||
        config.callbackUri !== attempt.callback ||
        config.createAttempt !== attempt.factory ||
        trustHash(config.trust) !== attempt.trustHash ||
        oauthMetadata(config) !== attempt.oauthMetadata ||
        !sameOAuthSecret(config, attempt.oauthSecret) ||
        !cloudEligible(current) ||
        current.reservedCpfs.has(attempt.cpf) ||
        Boolean(current.binding) !== Boolean(original.binding) ||
        current.binding?.cpf !== original.binding?.cpf ||
        (current.localIdentity && current.localIdentity.cpf !== attempt.cpf) ||
        current.crm !== original.crm ||
        current.name !== original.name)
    )
      throw new AppError("A configuração de assinatura mudou.", 409);
    if (
      !isRemote(attempt.mode) &&
      ((attempt.mode === "externalPdf" ? !externalEnabled(c) : !isLocal(c)) ||
        current.configuredMismatch ||
        !current.crm ||
        current.reservedCpfs.has(attempt.cpf) ||
        Boolean(current.binding) !== Boolean(original.binding) ||
        current.binding?.cpf !== original.binding?.cpf ||
        (current.binding && current.binding.cpf !== attempt.cpf) ||
        current.crm !== original.crm ||
        current.name !== original.name ||
        (current.localIdentity &&
          (current.localIdentity.cpf !== attempt.cpf || current.localIdentity.crm !== current.crm)))
    )
      throw new AppError("Identidade ou acesso local alterado.", 409);
    const latest = source(r, attempt.kind, attempt.sourceId, attempt.updatedAt);
    if (
      latest.head !== attempt.snapshot.head ||
      latest.patientHead !== attempt.snapshot.patientHead ||
      latest.previousSignedPdfSha256 !== attempt.snapshot.previousSignedPdfSha256 ||
      latest.previousSourceHead !== attempt.snapshot.previousSourceHead
    )
      throw new AppError("O documento ou cadastro do paciente mudou.", 409);
    return current;
  };
  const find = (c: Context) => {
    const attempt = attempts.get(c.req.param("id") ?? "");
    if (!attempt) throw new AppError("Operação não encontrada ou expirada.", 404);
    return attempt;
  };
  app.get("/api/vidaas/status", async (c) => {
    const primary = readConfig("vidaas");
    const config = getConfig("vidaas", primary);
    const bird = getConfig("birdid", primary);
    const safe = getConfig("safeid", primary);
    return c.json(
      await run(c, "clinical:write", (r) => {
        const owner = authority(r, c, config);
        const birdOwner = authority(r, c, bird);
        const safeOwner = authority(r, c, safe);
        return {
          available: cloudEligible(owner),
          birdid: cloudEligible(birdOwner),
          safeid: cloudEligible(safeOwner),
          safeidRequiresCpf:
            cloudEligible(safeOwner) && !safeOwner.binding && !safeOwner.localIdentity,
          birdidRequiresCpf:
            cloudEligible(birdOwner) && !birdOwner.binding && !birdOwner.localIdentity,
          vidaasRequiresCpf: cloudEligible(owner) && !owner.binding && !owner.localIdentity,
          windows: Boolean(
            isLocal(c) && !owner.configuredMismatch && owner.crm && local.available(),
          ),
          serpro: Boolean(isLocal(c) && !owner.configuredMismatch && owner.crm),
          a1: Boolean(
            isLocal(c) && !owner.configuredMismatch && owner.crm && local.a1?.available(),
          ),
          pkcs11: Boolean(
            isLocal(c) && !owner.configuredMismatch && owner.crm && local.pkcs11?.available(),
          ),
          externalPdf: Boolean(externalEnabled(c) && !owner.configuredMismatch && owner.crm),
          bound: Boolean(owner.localIdentity),
        };
      }),
    );
  });
  app.post("/api/vidaas/certificates", async (c) => {
    const input = Schema.decodeUnknownSync(
      Schema.Struct({
        cpf: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{11}$/u))),
      }),
    )(await c.req.json());
    const owner = await run(c, "clinical:write", (r) => authority(r, c, getConfig()));
    const cpf = owner.binding?.cpf ?? owner.localIdentity?.cpf ?? input.cpf;
    if (
      !isLocal(c) ||
      !owner.crm ||
      !local.available() ||
      owner.configuredMismatch ||
      !cpf ||
      owner.reservedCpfs.has(cpf) ||
      (input.cpf && input.cpf !== cpf) ||
      (owner.localIdentity &&
        (owner.localIdentity.crm !== owner.crm || owner.localIdentity.cpf !== cpf))
    )
      throw new AppError("Informe o CPF do titular do certificado no cadastro local.", 403);
    let listed: Awaited<ReturnType<typeof local.list>>;
    try {
      listed = await local.list();
    } catch (error) {
      if (error instanceof WindowsSigningError) throw new AppError(error.message, 409);
      throw new AppError("Não foi possível acessar os certificados do Windows.", 503);
    }
    await run(c, "clinical:write", (r) => {
      const current = authority(r, c, getConfig());
      if (
        sessionKey(current) !== sessionKey(owner) ||
        current.crm !== owner.crm ||
        current.configuredMismatch ||
        current.reservedCpfs.has(cpf) ||
        current.binding?.cpf !== owner.binding?.cpf ||
        current.localIdentity?.cpf !== owner.localIdentity?.cpf
      )
        throw new AppError("Identidade alterada.", 409);
    });
    return c.json({
      certificates: listed
        .filter((item) => {
          try {
            return icpCertificateCpf(item.certificate) === cpf;
          } catch {
            return false;
          }
        })
        .map(({ fingerprint, subject, expiresAt }) => ({ fingerprint, subject, expiresAt })),
    });
  });
  app.post("/api/vidaas/prepare", async (c) => {
    const input = Schema.decodeUnknownSync(prepareClinicalSigningInput)(await c.req.json());
    const mode = input.provider ?? "vidaas";
    if (input.kind === "consultation" && mode === "serpro")
      throw new AppError(
        "Selecione uma assinatura PAdES incorporada para certificar o atendimento.",
        400,
      );
    if (input.kind === "consultation" && input.pdfBase64 !== undefined)
      throw new AppError("A assinatura do atendimento exige o PDF canônico do Pluma.", 400);
    if (mode === "externalPdf" && (!externalEnabled(c) || input.pdfBase64 !== undefined))
      throw new AppError("Importação de assinatura externa indisponível para este PDF.", 403);
    if (input.pdfBase64 !== undefined && input.aiAssistanceDisclosed)
      throw new AppError("Informe o auxílio de IA no documento canônico, antes de assinar.", 400);
    const config = getConfig(mode);
    const { owner, snapshot, document } = await run(c, "clinical:write", (r) => {
      const currentOwner = authority(r, c, config);
      const currentSnapshot = source(r, input.kind, input.sourceId, input.expectedUpdatedAt);
      return {
        owner: currentOwner,
        snapshot: currentSnapshot,
        document:
          input.pdfBase64 === undefined
            ? sourceLines(r, input.kind, input.sourceId, currentOwner, input.letterheadId)
            : undefined,
      };
    });
    const cpf = owner.binding?.cpf ?? owner.localIdentity?.cpf ?? input.cpf;
    if (
      isRemote(mode) &&
      (!config ||
        !cloudEligible(owner) ||
        !cpf ||
        owner.reservedCpfs.has(cpf) ||
        (input.cpf && input.cpf !== cpf))
    )
      throw new AppError("Provedor de assinatura em nuvem não configurado para este médico.", 503);
    if (
      !isRemote(mode) &&
      ((mode === "externalPdf" ? !externalEnabled(c) : !isLocal(c)) ||
        owner.configuredMismatch ||
        !owner.crm ||
        !cpf ||
        owner.reservedCpfs.has(cpf) ||
        (owner.binding && input.cpf && owner.binding.cpf !== input.cpf) ||
        (owner.localIdentity &&
          (owner.localIdentity.crm !== owner.crm ||
            owner.localIdentity.cpf !== cpf ||
            (input.cpf && input.cpf !== owner.localIdentity.cpf))) ||
        (mode === "windows" && !local.available()) ||
        (mode === "a1" && !local.a1?.available()) ||
        (mode === "pkcs11" && !local.pkcs11?.available()))
    )
      throw new AppError("Informe o CPF do titular e o CRM no cadastro local.", 403);
    if (!cpf) throw new AppError("Identidade indisponível.", 403);
    const {
      renderClinicalSourcePdfWithLayout,
      prepareClinicalPdf,
      prepareDetachedClinicalPdf,
      ClinicalPdfLayoutError,
    } = await loadClinicalPdf();
    const previous = [...attempts.values()].find((a) => sessionKey(a.owner) === sessionKey(owner));
    if (previous) {
      if (previous.phase !== "prepared" && previous.phase !== "authorized")
        throw new AppError("Conclua ou cancele a assinatura anterior.", 409);
      remove(previous);
    }
    if (attempts.size >= 8) throw new AppError("Conclua ou cancele a assinatura anterior.", 409);
    let bytes: Buffer | undefined;
    const id = randomUUID(),
      expires = Date.now() + (mode === "externalPdf" ? 15 : 5) * 60_000;
    const timer = setTimeout(() => {
      const pending = attempts.get(id);
      if (pending) remove(pending);
    }, expires - Date.now());
    timer.unref();
    const attempt: Attempt = {
      id,
      owner,
      kind: input.kind,
      sourceId: input.sourceId,
      updatedAt: input.expectedUpdatedAt,
      snapshot,
      prepared: null,
      provider: null,
      phase: "preparing",
      expires,
      timer,
      channel: config?.channel ?? "",
      callback: config?.callbackUri ?? "",
      factory: config?.createAttempt,
      trustHash: trustHash(config?.trust),
      oauthMetadata: oauthMetadata(config),
      oauthSecret: oauthSecret(config),
      mode,
      cpf,
      original: null,
      sourceOrigin: input.pdfBase64 === undefined ? "clinical_record" : "external_reviewed",
      aiAssistanceDisclosed: input.aiAssistanceDisclosed,
    };
    attempts.set(id, attempt);
    try {
      const preparedAt = new Date();
      let signatureBox: CertificationBox | undefined;
      if (document) {
        const rendered = await renderClinicalSourcePdfWithLayout(document.lines, {
          ...document.options,
          ...(mode === "serpro"
            ? {}
            : {
                certification: {
                  physician: owner.name + " - " + owner.crm,
                  revision: snapshot.head,
                  at: preparedAt,
                  qr: encodeQrMatrix("https://validar.iti.gov.br/"),
                  aiAssistanceDisclosed: input.aiAssistanceDisclosed,
                },
              }),
        });
        bytes = rendered.pdf;
        signatureBox = rendered.signatureBox;
      } else {
        if (input.pdfBase64 === undefined) throw new AppError("PDF inválido.", 400);
        bytes = Buffer.from(input.pdfBase64, "base64");
        if (bytes.toString("base64") !== input.pdfBase64) throw new AppError("PDF inválido.", 400);
      }
      attempt.prepared =
        mode === "serpro" || mode === "externalPdf"
          ? await prepareDetachedClinicalPdf(bytes)
          : await prepareClinicalPdf(
              bytes,
              owner.name,
              preparedAt,
              input.padesProfile,
              signatureBox,
            );
      if (mode === "serpro") attempt.original = attempt.prepared.pdf;
      await run(c, "clinical:write", (r) => check(r, c, attempt, getConfig(attempt.mode)));
      attempt.phase = "prepared";
      return c.json({ attemptId: id, expiresAt: new Date(expires).toISOString() }, 201);
    } catch (error) {
      remove(attempt);
      if (error instanceof ClinicalPdfLayoutError) throw new AppError(error.message, 400);
      throw new AppError("Não foi possível preparar este PDF estático ou a versão mudou.", 400);
    } finally {
      bytes?.fill(0);
    }
  });
  app.get("/api/vidaas/attempts/:id/preview", async (c) => {
    const a = find(c);
    await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
    if (a.phase !== "prepared" || !a.prepared) throw new AppError("Prévia indisponível.", 409);
    // User-supplied PDFs remain download-only even if the request asks for inline display.
    const inline = a.sourceOrigin === "clinical_record" && c.req.query("view") === "inline";
    return new Response(Uint8Array.from(a.original ?? a.prepared.pdf), {
      headers: {
        "Content-Type": inline ? "application/pdf" : "application/octet-stream",
        "Content-Disposition": (inline ? "inline" : "attachment") + '; filename="revisar.pdf"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
      },
    });
  });
  app.get("/api/vidaas/attempts/:id/preview-json", async (c) => {
    const a = find(c);
    await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
    if (a.phase !== "prepared" || !a.prepared) throw new AppError("Prévia indisponível.", 409);
    return c.json({ pdfBase64: (a.original ?? a.prepared.pdf).toString("base64") }, 200, {
      "Cache-Control": "no-store",
    });
  });
  app.post("/api/vidaas/attempts/:id/begin", async (c) => {
    const a = find(c),
      config = getConfig(a.mode);
    Schema.decodeUnknownSync(Schema.Struct({ reviewed: Schema.Literal(true) }))(await c.req.json());
    const current = await run(c, "clinical:write", (r) => check(r, c, a, config));
    if (
      !isRemote(a.mode) ||
      a.phase !== "prepared" ||
      !a.prepared ||
      !config ||
      !cloudEligible(current)
    )
      throw new AppError("Autorização indisponível.", 409);
    a.phase = "authorizing";
    try {
      a.provider =
        config.createAttempt?.(a.cpf) ??
        (config.safeid
          ? new BirdIdSigningAttempt(config.safeid, a.cpf)
          : config.birdid
            ? new BirdIdSigningAttempt(config.birdid, a.cpf)
            : new VidaasSigningAttempt({
                channel: config.channel,
                callbackUri: config.callbackUri,
                physicianCpf: a.cpf,
                ...(config.fetcher ? { fetcher: config.fetcher } : {}),
              }));
      const authorization = Schema.decodeUnknownSync(clinicalSigningAuthorization)(
        await a.provider.beginAuthorization(),
      );
      if (
        authorization.kind === "qr" &&
        (!a.provider.pollAuthorization || Buffer.byteLength(authorization.payload) > 400)
      )
        throw new Error("Unsupported QR authorization");
      a.authorizationKind = authorization.kind;
      await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
      a.phase = "authorized";
      return c.json(authorization, 200, { "Cache-Control": "no-store" });
    } catch {
      remove(a);
      throw new AppError("Não foi possível iniciar a autorização do certificado.", 502);
    }
  });
  app.post("/api/vidaas/attempts/:id/poll", async (c) => {
    const a = find(c);
    await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
    if (
      !isRemote(a.mode) ||
      a.phase !== "authorized" ||
      a.authorizationKind !== "qr" ||
      !a.provider?.pollAuthorization
    )
      throw new AppError("Autorização indisponível.", 409);
    if (a.qrReady) return c.json({ status: "authorized" }, 200, { "Cache-Control": "no-store" });
    if (Date.now() < (a.nextPoll ?? 0))
      return c.json({ status: "pending" }, 200, { "Cache-Control": "no-store" });
    a.phase = "polling";
    a.nextPoll = Date.now() + 2000;
    try {
      const status = Schema.decodeUnknownSync(clinicalSigningPoll)({
        status: await a.provider.pollAuthorization(),
      });
      await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
      if (status.status === "denied") remove(a);
      else {
        a.qrReady = status.status === "authorized";
        a.phase = "authorized";
      }
      return c.json(status, 200, { "Cache-Control": "no-store" });
    } catch {
      remove(a);
      throw new AppError("Não foi possível verificar a autorização.", 409);
    }
  });
  const archiveSigned = async (
    c: Context,
    a: Attempt,
    signedPdf: Buffer,
    pdfHash: string,
    result: {
      policyOid: "2.16.76.1.7.1.11.1.3" | "2.16.76.1.7.1.1.2.2" | "2.16.76.1.7.1.1.2.3";
      contentSha256: string;
      certificateSha256: string;
      verifiedAt: string;
      signatureId: string;
      evidence: { chain: string[]; crls: string[] };
    },
    detachedCms?: Buffer,
  ) => {
    return c.json(
      await run(c, "clinical:write", (r) => {
        const current = check(r, c, a, getConfig(a.mode));
        bindVerifiedSigningIdentity(r.context.vault, r.context.actor, a.cpf, current.crm!);
        const common = {
          patientId: a.snapshot.patientId,
          consultationId: a.snapshot.consultationId,
          notes: "",
          resultText: "",
        };
        const archived = archiveSigningEvidence(
          {
            version: 1,
            provider: a.mode,
            policyOid: result.policyOid,
            sourceId: a.sourceId,
            sourceKind: a.kind,
            sourceOrigin: a.sourceOrigin,
            sourceHead: a.snapshot.head,
            sourceUpdatedAt: a.updatedAt,
            patientHead: a.snapshot.patientHead,
            ...(a.aiAssistanceDisclosed !== undefined
              ? { aiAssistanceDisclosed: a.aiAssistanceDisclosed }
              : {}),
            ...(a.snapshot.previousSignedPdfSha256 && a.snapshot.previousSourceHead
              ? {
                  previousSignedPdfSha256: a.snapshot.previousSignedPdfSha256,
                  previousSourceHead: a.snapshot.previousSourceHead,
                }
              : {}),
            sourceSha256: a.prepared!.sourceSha256,
            pdfSha256: pdfHash,
            contentSha256: result.contentSha256,
            certificateSha256: result.certificateSha256,
            verifiedAt: result.verifiedAt,
            signatureId: result.signatureId,
            crm: current.crm,
            professionalRegistration:
              isRemote(a.mode) && a.owner.binding ? "operator-configured" : "self-declared",
          },
          result.evidence,
          (fileName, title, bytes) =>
            r.documents.createArchiveReceipt({
              ...common,
              documentType: "other",
              title,
              fileName,
              mimeType: "text/plain",
              sizeBytes: bytes.length,
              contentBase64: bytes.toString("base64"),
            }).id,
        );
        const detached = detachedCms
          ? r.documents.createArchiveReceipt({
              ...common,
              documentType: "other",
              title: "Assinatura digital destacada (CAdES)",
              fileName: "documento-assinado.p7s",
              mimeType: "application/pkcs7-signature",
              sizeBytes: detachedCms.length,
              contentBase64: detachedCms.toString("base64"),
            })
          : null;
        const document = r.documents.createArchiveReceipt(
          {
            ...common,
            documentType: "pdf",
            title:
              a.kind === "consultation"
                ? (a.snapshot.previousSignedPdfSha256 ? "Adendo de atendimento" : "Atendimento") +
                  (detached ? " com assinatura destacada" : " assinado ICP-Brasil")
                : detached
                  ? "Documento clínico com assinatura destacada"
                  : "Documento clínico assinado ICP-Brasil",
            fileName: "documento-assinado.pdf",
            mimeType: "application/pdf",
            sizeBytes: signedPdf.length,
            contentBase64: signedPdf.toString("base64"),
          },
          {
            provider: a.mode,
            policyOid: result.policyOid,
            sourceKind: a.kind,
            sourceOrigin: a.sourceOrigin,
            sourceId: a.sourceId,
            sourceHead: a.snapshot.head,
            sourceUpdatedAt: a.updatedAt,
            patientHead: a.snapshot.patientHead,
            ...(a.aiAssistanceDisclosed !== undefined
              ? { aiAssistanceDisclosed: a.aiAssistanceDisclosed }
              : {}),
            ...(a.snapshot.previousSignedPdfSha256 && a.snapshot.previousSourceHead
              ? {
                  previousSignedPdfSha256: a.snapshot.previousSignedPdfSha256,
                  previousSourceHead: a.snapshot.previousSourceHead,
                }
              : {}),
            sha256: pdfHash,
            ...(detached ? { detachedSignatureDocumentId: detached.id } : {}),
            contentSha256: result.contentSha256,
            certificateSha256: result.certificateSha256,
            evidenceDocumentId: archived.documentId,
            ...(archived.partIds.length ? { evidencePartDocumentIds: archived.partIds } : {}),
            signerUserId: current.userId,
            verifiedAt: result.verifiedAt,
          },
        );
        return {
          documentId: document.id,
          sha256: pdfHash,
          ...(detached ? { detachedSignatureDocumentId: detached.id } : {}),
        };
      }),
      201,
    );
  };
  app.post("/api/vidaas/attempts/:id/finish", async (c) => {
    const a = find(c),
      config = getConfig(a.mode);
    const { credentialId } = Schema.decodeUnknownSync(
      Schema.Struct({
        credentialId: Schema.optionalKey(
          Schema.String.check(
            Schema.isPattern(/^(?:[A-Za-z0-9_-]{1,200}|[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{1,200})$/u),
          ),
        ),
      }),
    )(await c.req.json());
    await run(c, "clinical:write", (r) => check(r, c, a, config));
    if (
      !isRemote(a.mode) ||
      a.phase !== "authorized" ||
      !a.provider ||
      !a.prepared ||
      !config ||
      (a.authorizationKind === "qr" ? !a.qrReady || credentialId !== undefined : !credentialId)
    )
      throw new AppError("Autorização indisponível.", 409);
    a.phase = "signing";
    let pdf: Buffer | undefined;
    try {
      const result = await finishRemotePades(
        a.provider,
        credentialId,
        a.prepared.content,
        a.cpf,
        config.trust ?? ((leaf) => local.trust(leaf)),
        () => run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode))),
      );
      pdf = a.prepared.embed(result.cms);
      const { extractClinicalPdfSignature } = await loadClinicalPdf();
      const parsed = await extractClinicalPdfSignature(pdf);
      if (
        !parsed.content.equals(a.prepared.content) ||
        !parsed.cms.equals(result.cms) ||
        result.contentSha256 !== a.prepared.contentSha256
      )
        throw new Error("PDF mismatch");
      return await archiveSigned(c, a, pdf, parsed.sha256, result);
    } catch {
      throw new AppError(
        "Assinatura não arquivada: autorização, certificado, PDF ou versão inválidos.",
        409,
      );
    } finally {
      pdf?.fill(0);
      remove(a);
    }
  });
  app.post("/api/vidaas/attempts/:id/serpro-hash", async (c) => {
    const a = find(c);
    const input = Schema.decodeUnknownSync(
      Schema.Struct({
        reviewed: Schema.Literal(true),
        algorithm: Schema.Literals(["sha256", "sha512"]),
      }),
    )(await c.req.json());
    await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
    if (a.mode !== "serpro" || a.phase !== "prepared" || !a.original)
      throw new AppError("Autorização indisponível.", 409);
    a.phase = "authorized";
    return c.json({ digest: createHash(input.algorithm).update(a.original).digest("base64") });
  });
  app.post("/api/vidaas/attempts/:id/import-signed", async (c) => {
    const a = find(c);
    if (a.mode !== "externalPdf" || !externalEnabled(c) || a.phase !== "prepared" || !a.prepared)
      throw new AppError("Importação de assinatura indisponível.", 409);
    await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
    const { reviewed, pdfBase64 } = Schema.decodeUnknownSync(
      Schema.Struct({
        reviewed: Schema.Literal(true),
        pdfBase64: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(14 * 1024 * 1024)),
      }),
      { onExcessProperty: "error" },
    )(await c.req.json());
    if (!reviewed || a.phase !== "prepared" || !a.prepared)
      throw new AppError("Revise o PDF antes de importar.", 409);
    a.phase = "signing";
    const pdf = Buffer.from(pdfBase64, "base64");
    let extracted: Awaited<ReturnType<typeof extractExternalClinicalPdfSignature>> | undefined;
    try {
      if (pdf.toString("base64") !== pdfBase64) throw new Error("Invalid PDF encoding");
      const renderer = await loadClinicalPdf();
      extracted = await renderer.extractExternalClinicalPdfSignature(a.prepared.pdf, pdf);
      const result = await verifyExternalClinicalPades(
        extracted.content,
        extracted.cms,
        a.cpf,
        local.trust,
      );
      return await archiveSigned(c, a, pdf, extracted.sha256, { ...result, signatureId: a.id });
    } catch {
      throw new AppError(
        "PDF não arquivado: a versão, o perfil da assinatura, o certificado ou a LCR não puderam ser confirmados.",
        409,
      );
    } finally {
      pdf.fill(0);
      extracted?.content.fill(0);
      extracted?.cms.fill(0);
      remove(a);
    }
  });
  const localPadesInput = Schema.Union([
    Schema.Struct({
      provider: Schema.Literal("windows"),
      reviewed: Schema.Literal(true),
      fingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    }),
    Schema.Struct({
      provider: Schema.Literal("a1"),
      reviewed: Schema.Literal(true),
      password: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
      pkcs12Base64: Schema.optionalKey(
        Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1398104)),
      ),
    }),
    Schema.Struct({
      provider: Schema.Literal("pkcs11"),
      reviewed: Schema.Literal(true),
      password: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    }),
  ]);
  async function signLocalPades(
    prepared: Prepared,
    cpf: string,
    input: typeof localPadesInput.Type,
    checkAccess: () => Promise<unknown>,
  ) {
    const cert =
      input.provider === "windows"
        ? (await local.list(input.fingerprint)).find(
            (item) => item.fingerprint === input.fingerprint,
          )
        : input.provider === "a1" && input.pkcs12Base64 !== undefined
          ? await local.a1?.unlockFile?.(input.password, input.pkcs12Base64)
          : await local[input.provider]?.unlock(input.password);
    if (!cert || icpCertificateCpf(cert.certificate) !== cpf)
      throw new AppError("Nenhum certificado ICP-Brasil corresponde ao CPF do médico.", 409);
    const trust = await local.trust(
      cert.certificate,
      "intermediates" in cert ? cert.intermediates : undefined,
    );
    await checkAccess();
    const result = await createPadesCms(
      prepared.content,
      cert.certificate,
      cpf,
      trust,
      async (attributes) => {
        await checkAccess();
        return input.provider === "windows"
          ? local.sign(input.fingerprint, attributes)
          : "sign" in cert
            ? cert.sign(attributes)
            : Promise.reject(new Error("Missing signer"));
      },
    );
    const pdf = prepared.embed(result.cms);
    const { extractClinicalPdfSignature } = await loadClinicalPdf();
    const parsed = await extractClinicalPdfSignature(pdf);
    if (!parsed.content.equals(prepared.content) || !parsed.cms.equals(result.cms))
      throw new Error("PDF mismatch");
    return { pdf, parsed, result };
  }
  // Fixed, non-clinical document: never creates a patient, fact or identity binding.
  const smokeSessions = new Set<string>();
  app.post("/api/vidaas/smoke-local", async (c) => {
    const input = Schema.decodeUnknownSync(
      Schema.Struct({
        cpf: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{11}$/u))),
        method: localPadesInput,
        padesProfile: Schema.optionalKey(Schema.Literals(["pades-etsi", "pbad-pades"])),
      }),
    )(await c.req.json());
    if (!isLocal(c)) throw new AppError("Teste disponível somente no computador local.", 403);
    const owner = await run(c, "clinical:write", (r) => authority(r, c, getConfig()));
    const cpf = owner.binding?.cpf ?? owner.localIdentity?.cpf ?? input.cpf;
    if (
      !cpf ||
      !owner.crm ||
      owner.configuredMismatch ||
      owner.reservedCpfs.has(cpf) ||
      (input.cpf && input.cpf !== cpf) ||
      (owner.localIdentity &&
        (owner.localIdentity.crm !== owner.crm || owner.localIdentity.cpf !== cpf))
    )
      throw new AppError("Confira o CPF e o CRM do titular.", 403);
    const checkAccess = () =>
      run(c, "clinical:write", (r) => {
        const current = authority(r, c, getConfig());
        if (
          !isLocal(c) ||
          sessionKey(current) !== sessionKey(owner) ||
          current.crm !== owner.crm ||
          current.name !== owner.name ||
          current.configuredMismatch ||
          current.reservedCpfs.has(cpf) ||
          current.binding?.cpf !== owner.binding?.cpf ||
          current.localIdentity?.cpf !== owner.localIdentity?.cpf
        )
          throw new AppError("Identidade alterada.", 409);
      });
    const key = sessionKey(owner);
    if (smokeSessions.has(key)) throw new AppError("Teste em andamento.", 409);
    smokeSessions.add(key);
    let prepared: Prepared | undefined, pdf: Buffer | undefined;
    try {
      const { renderClinicalSourcePdfWithLayout, prepareClinicalPdf } = await loadClinicalPdf();
      const at = new Date();
      const rendered = await renderClinicalSourcePdfWithLayout(
        [
          "PLUMA HEALTH - TESTE FICTÍCIO / SEM VALOR CLÍNICO",
          "Documento de teste de assinatura digital. Não contém dados de pacientes.",
        ],
        {
          certification: {
            physician: owner.name + " - " + owner.crm,
            revision: "SMOKE-SYNTHETIC",
            at,
            qr: encodeQrMatrix("https://validar.iti.gov.br/"),
          },
        },
      );
      try {
        prepared = await prepareClinicalPdf(
          rendered.pdf,
          owner.name,
          at,
          input.padesProfile,
          rendered.signatureBox,
        );
      } finally {
        rendered.pdf.fill(0);
      }
      await checkAccess();
      const signed = await signLocalPades(prepared, cpf, input.method, checkAccess);
      pdf = signed.pdf;
      await checkAccess();
      return c.json({ pdfBase64: pdf.toString("base64"), sha256: signed.parsed.sha256 }, 200, {
        "Cache-Control": "no-store",
      });
    } catch (error) {
      if (error instanceof WindowsSigningError) throw new AppError(error.message, 409);
      if (error instanceof AppError) throw error;
      throw new AppError(
        "Teste recusado: confira certificado, senha, LCR e cadeia ICP-Brasil.",
        409,
      );
    } finally {
      pdf?.fill(0);
      prepared?.clear();
      smokeSessions.delete(key);
    }
  });
  app.post("/api/vidaas/attempts/:id/finish-local", async (c) => {
    const a = find(c);
    const input = Schema.decodeUnknownSync(
      Schema.Union([
        localPadesInput,
        Schema.Struct({
          provider: Schema.Literal("serpro"),
          cmsBase64: Schema.String.check(Schema.isMaxLength(1400000)),
        }),
      ]),
    )(await c.req.json());
    await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
    if (
      a.mode !== input.provider ||
      !a.prepared ||
      (input.provider !== "serpro" ? a.phase !== "prepared" : a.phase !== "authorized")
    )
      throw new AppError("Autorização indisponível.", 409);
    a.phase = "signing";
    let pdf: Buffer | undefined, cms: Buffer | undefined;
    try {
      if (input.provider !== "serpro") {
        const signed = await signLocalPades(a.prepared, a.cpf, input, () =>
          run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode))),
        );
        pdf = signed.pdf;
        const { parsed, result } = signed;
        return await archiveSigned(c, a, pdf, parsed.sha256, { ...result, signatureId: a.id });
      }
      if (!a.original) throw new Error("Missing source");
      cms = Buffer.from(input.cmsBase64, "base64");
      if (cms.toString("base64") !== input.cmsBase64) throw new Error("Invalid CMS");
      const result = await verifySerproDetached(a.original, cms, a.cpf, local.trust);
      pdf = Buffer.from(a.original);
      return await archiveSigned(
        c,
        a,
        pdf,
        createHash("sha256").update(pdf).digest("hex"),
        { ...result, signatureId: a.id },
        cms,
      );
    } catch (error) {
      if (error instanceof WindowsSigningError) throw new AppError(error.message, 409);
      if (error instanceof AppError) throw error;
      throw new AppError(
        "Assinatura local recusada: certificado, LCR, assinatura ou versão inválidos.",
        409,
      );
    } finally {
      pdf?.fill(0);
      cms?.fill(0);
      remove(a);
    }
  });
  app.delete("/api/vidaas/attempts/:id", async (c) => {
    const a = find(c);
    await run(c, "clinical:write", (r) => {
      const current = authority(r, c, null);
      if (
        current.sessionId !== a.owner.sessionId ||
        current.vaultId !== a.owner.vaultId ||
        current.deviceId !== a.owner.deviceId ||
        current.userId !== a.owner.userId
      )
        throw new AppError("Operação não encontrada.", 404);
    });
    if (a.phase === "signing" || a.phase === "authorizing")
      throw new AppError("Operação em andamento.", 409);
    remove(a);
    return c.json({ cancelled: true });
  });
  return (sessionIds?: readonly string[], userId?: string) => {
    const matches = (owner: Owner) =>
      userId !== undefined
        ? owner.userId === userId
        : !sessionIds || sessionIds.includes(owner.sessionId);
    for (const attempt of attempts.values()) if (matches(attempt.owner)) remove(attempt);
  };
}
