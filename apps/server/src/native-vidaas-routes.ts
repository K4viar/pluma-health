import { createHash, randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import { Schema } from "effect";
import { AppError } from "@medsuite/shared/errors";
import { richTextToPlainText } from "@medsuite/shared/rich-text";
import {
  prepareClinicalSigningInput,
  type SigningSourceKind,
  type ClinicalSigningProvider,
} from "@medsuite/contracts/patient-document";
import {
  readVaultSession,
  readLocalAuthState,
  bindVerifiedSigningIdentity,
} from "@medsuite/server-runtime/native-auth";
import type { NativeClinicalRepository } from "@medsuite/server-runtime/native-clinical";
import { VidaasSigningAttempt } from "@medsuite/vault-crypto/vidaas";
import {
  prepareClinicalPdf,
  renderClinicalSourcePdf,
  prepareDetachedClinicalPdf,
  extractClinicalPdfSignature,
} from "@medsuite/vault-crypto/clinical-pdf";
import {
  createPadesCms,
  icpCertificateCpf,
  verifySerproDetached,
} from "@medsuite/vault-crypto/pades-cms";
import { discoverIcpTrust } from "@medsuite/vault-crypto/icp-trust";
import {
  listWindowsCertificates,
  signWindowsAttributes,
  windowsSigningAvailable,
} from "./native-windows-signing";
import type { NativeClinicalRunner } from "./native-clinical-routes";
import { readVidaasConfiguration, type VidaasConfiguration } from "./native-vidaas-config";

type Prepared = Awaited<ReturnType<typeof prepareClinicalPdf>>;
function authority(r: NativeClinicalRepository, c: Context, config: VidaasConfiguration | null) {
  const active = readVaultSession(r.context.vault, c.req.raw.headers);
  if (!active || active.user.id !== r.context.actor.id) throw new AppError("Sessão expirada.", 401);
  const vaultId = r.context.vault.vaultId,
    deviceId = r.context.vault.deviceId;
  const binding = config?.physicians.find(
    (p) => p.vaultId === vaultId && p.userId === active.user.id && p.crm === active.user.crm,
  );
  const localIdentity = readLocalAuthState(r.context.vault).state.users.find(
    (user) => user.id === active.user.id,
  )?.signingIdentity;
  return {
    crm: active.user.crm,
    localIdentity,
    sessionId: active.sessionId,
    userId: active.user.id,
    name: active.user.name,
    vaultId,
    deviceId,
    binding,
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
) {
  const entity = r.context.require(kind, id).entity;
  const patient = r.context.patient(entity.patientId);
  const header = [
    "Pluma Health",
    "Paciente: " + patient.fullName,
    "CPF: " + patient.documentId,
    "Nascimento: " + patient.dateOfBirth,
    "Médico: " + owner.name + " - " + owner.crm,
    "Versão: " + entity.updatedAt,
    "",
  ];
  if ("contentJson" in entity) {
    if (!supported(entity.contentJson))
      throw new AppError(
        "Documento com formatação especial: utilize o PDF externo e revise todas as páginas.",
        400,
      );
    return [...header, entity.title, "", richTextToPlainText(entity.contentJson)];
  }
  if ("medications" in entity)
    return [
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
    ];
  if ("requestedExams" in entity)
    return [
      ...header,
      "Solicitação de exames",
      "",
      ...entity.requestedExams,
      "",
      "Indicação clínica: " + entity.clinicalIndication,
      entity.notes,
    ];
  return [
    ...header,
    "Atestado médico",
    "",
    entity.body,
    ...(entity.startDate ? ["Data inicial: " + entity.startDate] : []),
    ...(entity.durationDays !== null ? ["Duração (dias): " + entity.durationDays] : []),
  ];
}
type Snapshot = ReturnType<typeof source>;
type Owner = ReturnType<typeof authority>;
type Attempt = {
  id: string;
  owner: Owner;
  kind: SigningSourceKind;
  sourceId: string;
  updatedAt: string;
  snapshot: Snapshot;
  prepared: Prepared | null;
  provider: VidaasSigningAttempt | null;
  phase: "preparing" | "prepared" | "authorizing" | "authorized" | "signing";
  expires: number;
  timer: ReturnType<typeof setTimeout>;
  channel: string;
  callback: string;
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
};
export function registerNativeVidaasRoutes(
  app: Hono,
  run: NativeClinicalRunner,
  readConfig = readVidaasConfiguration,
  isLocal: (c: Context) => boolean = () => false,
  local: LocalSigningAdapter = {
    available: windowsSigningAvailable,
    list: listWindowsCertificates,
    sign: signWindowsAttributes,
    trust: discoverIcpTrust,
  },
): void {
  const attempts = new Map<string, Attempt>();
  const remove = (attempt: Attempt) => {
    attempts.delete(attempt.id);
    clearTimeout(attempt.timer);
    attempt.provider?.clear();
    attempt.prepared?.clear();
    attempt.original?.fill(0);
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
      attempt.mode === "vidaas" &&
      (!config ||
        config.channel !== attempt.channel ||
        config.callbackUri !== attempt.callback ||
        !current.binding ||
        current.binding.cpf !== original.binding?.cpf ||
        (current.localIdentity && current.localIdentity.cpf !== current.binding.cpf) ||
        current.binding.crm !== original.binding?.crm ||
        current.name !== original.name)
    )
      throw new AppError("A configuração de assinatura mudou.", 409);
    if (
      attempt.mode !== "vidaas" &&
      (!isLocal(c) ||
        !current.crm ||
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
    const config = readConfig();
    return c.json(
      await run(c, "clinical:write", (r) => {
        const owner = authority(r, c, config);
        return {
          available: Boolean(owner.binding),
          windows: Boolean(isLocal(c) && owner.crm && local.available()),
          serpro: Boolean(isLocal(c) && owner.crm),
          bound: Boolean(owner.localIdentity),
        };
      }),
    );
  });
  app.get("/api/vidaas/certificates", async (c) => {
    await run(c, "clinical:write", (r) => {
      if (!isLocal(c) || !authority(r, c, null).crm || !local.available())
        throw new AppError("Certificados locais indisponíveis.", 403);
    });
    try {
      return c.json({
        certificates: (await local.list()).map(({ fingerprint, subject, expiresAt }) => ({
          fingerprint,
          subject,
          expiresAt,
        })),
      });
    } catch {
      throw new AppError("Não foi possível acessar os certificados do Windows.", 503);
    }
  });
  app.post("/api/vidaas/prepare", async (c) => {
    const input = Schema.decodeUnknownSync(prepareClinicalSigningInput)(await c.req.json());
    const config = readConfig();
    const { owner, snapshot, lines } = await run(c, "clinical:write", (r) => {
      const currentOwner = authority(r, c, config);
      const currentSnapshot = source(r, input.kind, input.sourceId, input.expectedUpdatedAt);
      return {
        owner: currentOwner,
        snapshot: currentSnapshot,
        lines:
          input.pdfBase64 === undefined
            ? sourceLines(r, input.kind, input.sourceId, currentOwner)
            : undefined,
      };
    });
    const mode = input.provider ?? "vidaas";
    const cpf = mode === "vidaas" ? owner.binding?.cpf : (owner.localIdentity?.cpf ?? input.cpf);
    if (
      mode === "vidaas" &&
      (!config ||
        !owner.binding ||
        (owner.localIdentity && owner.localIdentity.cpf !== owner.binding.cpf))
    )
      throw new AppError("VIDaaS em nuvem não configurado para este médico.", 503);
    if (
      mode !== "vidaas" &&
      (!isLocal(c) ||
        !owner.crm ||
        !cpf ||
        (owner.localIdentity &&
          (owner.localIdentity.crm !== owner.crm ||
            (input.cpf && input.cpf !== owner.localIdentity.cpf))) ||
        (mode === "windows" && !local.available()))
    )
      throw new AppError("Informe o CPF do titular e o CRM no cadastro local.", 403);
    if (!cpf) throw new AppError("Identidade indisponível.", 403);
    if (
      attempts.size >= 8 ||
      [...attempts.values()].some((a) => a.owner.sessionId === owner.sessionId)
    )
      throw new AppError("Conclua ou cancele a assinatura anterior.", 409);
    let bytes: Buffer | undefined;
    const id = randomUUID(),
      expires = Date.now() + 5 * 60_000;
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
        mode === "serpro"
          ? await prepareDetachedClinicalPdf(bytes)
          : await prepareClinicalPdf(bytes, owner.name);
      if (mode === "serpro") attempt.original = attempt.prepared.pdf;
      await run(c, "clinical:write", (r) => check(r, c, attempt, readConfig()));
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
    await run(c, "clinical:write", (r) => check(r, c, a, readConfig()));
    if (a.phase !== "prepared" || !a.prepared) throw new AppError("Prévia indisponível.", 409);
    return new Response(Uint8Array.from(a.original ?? a.prepared.pdf), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="revisar.pdf"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
  app.post("/api/vidaas/attempts/:id/begin", async (c) => {
    const a = find(c),
      config = readConfig();
    Schema.decodeUnknownSync(Schema.Struct({ reviewed: Schema.Literal(true) }))(await c.req.json());
    const current = await run(c, "clinical:write", (r) => check(r, c, a, config));
    if (a.mode !== "vidaas" || a.phase !== "prepared" || !a.prepared || !config || !current.binding)
      throw new AppError("Autorização indisponível.", 409);
    a.phase = "authorizing";
    try {
      a.provider = new VidaasSigningAttempt({
        channel: config.channel,
        callbackUri: config.callbackUri,
        physicianCpf: current.binding.cpf,
        content: a.prepared.content,
        ...(config.fetcher ? { fetcher: config.fetcher } : {}),
      });
      const authorizationUrl = await a.provider.begin();
      await run(c, "clinical:write", (r) => check(r, c, a, readConfig()));
      a.phase = "authorized";
      return c.json({ authorizationUrl });
    } catch {
      remove(a);
      throw new AppError("Não foi possível iniciar a autorização VIDaaS.", 502);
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
        const current = check(r, c, a, readConfig());
        if (a.mode !== "vidaas")
          bindVerifiedSigningIdentity(r.context.vault, r.context.actor, a.cpf, current.crm!);
        const common = {
          patientId: a.snapshot.patientId,
          consultationId: a.snapshot.consultationId,
          notes: "",
          resultText: "",
        };
        const evidence = Buffer.from(
          JSON.stringify({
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
            professionalRegistration: a.mode === "vidaas" ? "operator-configured" : "self-declared",
            ...result.evidence,
          }),
          "utf8",
        );
        try {
          const archived = r.documents.createArchive({
            ...common,
            documentType: "other",
            title: "Evidência de validação de assinatura ICP-Brasil",
            fileName: "evidencia-assinatura.txt",
            mimeType: "text/plain",
            sizeBytes: evidence.length,
            contentBase64: evidence.toString("base64"),
          });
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
              evidenceDocumentId: archived.id,
              signerUserId: current.userId,
              verifiedAt: result.verifiedAt,
            },
          );
          return {
            documentId: document.id,
            sha256: pdfHash,
            ...(detached ? { detachedSignatureDocumentId: detached.id } : {}),
          };
        } finally {
          evidence.fill(0);
        }
      }),
      201,
    );
  };
  app.post("/api/vidaas/attempts/:id/finish", async (c) => {
    const a = find(c),
      config = readConfig();
    const { credentialId } = Schema.decodeUnknownSync(
      Schema.Struct({
        credentialId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,200}$/u)),
      }),
    )(await c.req.json());
    await run(c, "clinical:write", (r) => check(r, c, a, config));
    if (a.mode !== "vidaas" || a.phase !== "authorized" || !a.provider || !a.prepared || !config)
      throw new AppError("Autorização indisponível.", 409);
    a.phase = "signing";
    let pdf: Buffer | undefined;
    try {
      const result = await a.provider.finishPades(credentialId, config.trust);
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
    await run(c, "clinical:write", (r) => check(r, c, a, readConfig()));
    if (a.mode !== "serpro" || a.phase !== "prepared" || !a.original)
      throw new AppError("Autorização indisponível.", 409);
    a.phase = "authorized";
    return c.json({ digest: createHash(input.algorithm).update(a.original).digest("base64") });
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
          provider: Schema.Literal("serpro"),
          cmsBase64: Schema.String.check(Schema.isMaxLength(1400000)),
        }),
      ]),
    )(await c.req.json());
    await run(c, "clinical:write", (r) => check(r, c, a, readConfig()));
    if (
      a.mode !== input.provider ||
      !a.prepared ||
      (input.provider === "windows" ? a.phase !== "prepared" : a.phase !== "authorized")
    )
      throw new AppError("Autorização indisponível.", 409);
    a.phase = "signing";
    let pdf: Buffer | undefined, cms: Buffer | undefined;
    try {
      if (input.provider === "windows") {
        const cert = (await local.list()).find((item) => item.fingerprint === input.fingerprint);
        if (!cert || icpCertificateCpf(cert.certificate) !== a.cpf)
          throw new Error("Certificate mismatch");
        const trust = await local.trust(cert.certificate);
        const result = await createPadesCms(
          a.prepared.content,
          cert.certificate,
          a.cpf,
          trust,
          (attributes) => local.sign(input.fingerprint, attributes),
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
}
