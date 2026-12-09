import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import { Schema } from "effect";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import { AppError } from "@medsuite/shared/errors";
import { richTextToPlainText } from "@medsuite/shared/rich-text";
import {
  prepareClinicalSigningInput,
  clinicalSigningAuthorization,
  clinicalSigningPoll,
  type SigningSourceKind,
  type ClinicalSigningProvider,
} from "@medsuite/contracts/patient-document";
import {
  readVaultSession,
  readLocalAuthState,
  bindVerifiedSigningIdentity,
} from "@medsuite/server-runtime/native-auth";
import type { NativeClinicalRepository } from "@medsuite/server-runtime/native-clinical";
import {
  finishRemotePades,
  type RemoteSigningAttempt,
} from "@medsuite/vault-crypto/remote-signing";
import { BirdIdSigningAttempt } from "@medsuite/vault-crypto/birdid";
import { VidaasSigningAttempt } from "@medsuite/vault-crypto/vidaas";
import {
  prepareClinicalPdf,
  renderClinicalSourcePdf,
  prepareDetachedClinicalPdf,
  extractClinicalPdfSignature,
  extractExternalClinicalPdfSignature,
} from "@medsuite/vault-crypto/clinical-pdf";
import {
  createPadesCms,
  icpCertificateCpf,
  verifySerproDetached,
  verifyExternalClinicalPades,
} from "@medsuite/vault-crypto/pades-cms";
import { discoverIcpTrust } from "@medsuite/vault-crypto/icp-trust";
import {
  listWindowsCertificates,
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
import { unsignedDocumentFooter } from "@medsuite/contracts/settings";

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
  const patient = r.context.patient(entity.patientId);
  const existing = r.context
    .list("patientDocument", entity.patientId)
    .find(
      (d) =>
        d.entity.signedPdf?.sourceId === id &&
        d.entity.signedPdf.sourceHead === record.revision.head,
    );
  if (existing) throw new AppError("Esta versão já possui um PDF assinado.", 409);
  return {
    patientId: entity.patientId,
    consultationId: entity.consultationId,
    head: record.revision.head,
    patientHead: patient.revision.head,
  };
}
// Rich layouts are not safely representable by a text-only renderer.
const supported = (node: unknown): boolean => {
  if (!node || typeof node !== "object" || !("type" in node)) return false;
  if (node.type === "text")
    return (
      "text" in node &&
      typeof node.text === "string" &&
      (!("marks" in node) || (Array.isArray(node.marks) && node.marks.length === 0))
    );
  if (node.type === "hardBreak") return true;
  if (node.type !== "doc" && node.type !== "paragraph" && node.type !== "heading") return false;
  return (
    !("content" in node) ||
    node.content === undefined ||
    (Array.isArray(node.content) && node.content.every(supported))
  );
};
function sourceLines(
  r: NativeClinicalRepository,
  kind: SigningSourceKind,
  id: string,
  owner: Owner,
  letterheadId?: string,
) {
  const entity = r.context.require(kind, id).entity;
  const patient = r.context.patient(entity.patientId);
  const settings = r.administration.settings();
  const letterhead = letterheadId ? r.letterheads.get(letterheadId) : undefined;
  const clinic = letterhead ?? settings;
  const footer = letterhead?.footerText ?? settings.documentFooter;
  const finish = (lines: string[]) =>
    footer && footer !== unsignedDocumentFooter ? [...lines, "", footer] : lines;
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
  if ("contentJson" in entity) {
    if (!supported(entity.contentJson))
      throw new AppError(
        "Documento com formatação especial: utilize o PDF externo e revise todas as páginas.",
        400,
      );
    return finish([...header, entity.title, "", richTextToPlainText(entity.contentJson)]);
  }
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
) {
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
      (!isLocal(c) ||
        (attempt.mode === "externalPdf" && process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW !== "1") ||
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
      latest.patientHead !== attempt.snapshot.patientHead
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
          externalPdf: Boolean(
            isLocal(c) &&
            !owner.configuredMismatch &&
            owner.crm &&
            process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW === "1",
          ),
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
    } catch {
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
    if (
      mode === "externalPdf" &&
      (process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW !== "1" || input.pdfBase64 !== undefined)
    )
      throw new AppError("Importação de assinatura externa indisponível para este PDF.", 403);
    const config = getConfig(mode);
    const { owner, snapshot, lines } = await run(c, "clinical:write", (r) => {
      const currentOwner = authority(r, c, config);
      const currentSnapshot = source(r, input.kind, input.sourceId, input.expectedUpdatedAt);
      return {
        owner: currentOwner,
        snapshot: currentSnapshot,
        lines:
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
      (!isLocal(c) ||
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
    };
    attempts.set(id, attempt);
    try {
      if (input.pdfBase64 === undefined) bytes = await renderClinicalSourcePdf(lines!);
      else {
        bytes = Buffer.from(input.pdfBase64, "base64");
        if (bytes.toString("base64") !== input.pdfBase64) throw new AppError("PDF inválido.", 400);
      }
      attempt.prepared =
        mode === "serpro" || mode === "externalPdf"
          ? await prepareDetachedClinicalPdf(bytes)
          : await prepareClinicalPdf(bytes, owner.name);
      if (mode === "serpro") attempt.original = attempt.prepared.pdf;
      await run(c, "clinical:write", (r) => check(r, c, attempt, getConfig(attempt.mode)));
      attempt.phase = "prepared";
      return c.json({ attemptId: id, expiresAt: new Date(expires).toISOString() }, 201);
    } catch {
      remove(attempt);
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
            patientHead: a.snapshot.patientHead,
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
            r.documents.createArchive({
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
          ? r.documents.createArchive({
              ...common,
              documentType: "other",
              title: "Assinatura digital destacada (CAdES)",
              fileName: "documento-assinado.p7s",
              mimeType: "application/pkcs7-signature",
              sizeBytes: detachedCms.length,
              contentBase64: detachedCms.toString("base64"),
            })
          : null;
        const document = r.documents.createArchive(
          {
            ...common,
            documentType: "pdf",
            title: detached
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
            patientHead: a.snapshot.patientHead,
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
    if (
      a.mode !== "externalPdf" ||
      process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW !== "1" ||
      a.phase !== "prepared" ||
      !a.prepared
    )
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
      extracted = await extractExternalClinicalPdfSignature(a.prepared.pdf, pdf);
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
  app.post("/api/vidaas/attempts/:id/finish-local", async (c) => {
    const a = find(c);
    const input = Schema.decodeUnknownSync(
      Schema.Union([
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
        const cert =
          input.provider === "windows"
            ? (await local.list()).find((item) => item.fingerprint === input.fingerprint)
            : input.provider === "a1" && input.pkcs12Base64 !== undefined
              ? await local.a1?.unlockFile?.(input.password, input.pkcs12Base64)
              : await local[input.provider]?.unlock(input.password);
        if (!cert || icpCertificateCpf(cert.certificate) !== a.cpf)
          throw new Error("Certificate mismatch");
        const trust = await local.trust(cert.certificate);
        await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
        const result = await createPadesCms(
          a.prepared.content,
          cert.certificate,
          a.cpf,
          trust,
          async (attributes) => {
            await run(c, "clinical:write", (r) => check(r, c, a, getConfig(a.mode)));
            return input.provider === "windows"
              ? local.sign(input.fingerprint, attributes)
              : "sign" in cert
                ? cert.sign(attributes)
                : Promise.reject(new Error("Missing signer"));
          },
        );
        pdf = a.prepared.embed(result.cms);
        const parsed = await extractClinicalPdfSignature(pdf);
        if (!parsed.content.equals(a.prepared.content) || !parsed.cms.equals(result.cms))
          throw new Error("PDF mismatch");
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
    } catch {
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
