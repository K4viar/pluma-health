import { createHash, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { Schema } from "effect";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalSigningProvider, SigningSourceKind } from "@pluma/contracts/patient-document";
import {
  bindVerifiedSigningIdentity,
  readLocalAuthState,
  readVaultSession,
} from "@pluma/server-runtime/native-auth";
import type { NativeClinicalRepository } from "@pluma/server-runtime/native-clinical";
import {
  readApprovedDocument,
  reviewedDocumentPresentation,
} from "@pluma/server-runtime/document-review";
import { requirePrescriptionDelivery } from "@pluma/server-runtime/prescription-delivery";
import { requirePrescriptionClinicalOutput } from "@pluma/server-runtime/prescription-output-safety";
import type { RemoteSigningAttempt } from "@pluma/vault-crypto/remote-signing";
import type {
  ClinicalPdfOptions,
  ClinicalPdfPart,
  prepareClinicalPdf,
} from "@pluma/vault-crypto/clinical-pdf";
import { createPadesCms, icpCertificateCpf } from "@pluma/vault-crypto/pades-cms";
import type { discoverIcpTrust } from "@pluma/vault-crypto/icp-trust";
import type {
  listWindowsCertificates,
  signWindowsAttributes,
  windowsSigningAvailable,
} from "./native-windows-signing";
import type {
  a1Available,
  pkcs11Available,
  unlockA1,
  unlockA1File,
  unlockPkcs11,
} from "./native-local-certificate";
import type { VidaasConfiguration } from "./native-vidaas-config";
import { archiveSigningEvidence } from "./native-signing-evidence";

// Keep the PDF font tables out of startup and unrelated entry points.
export const loadClinicalPdf = () => import("@pluma/vault-crypto/clinical-pdf");
export type Prepared = Awaited<ReturnType<typeof prepareClinicalPdf>>;

export function authority(
  r: NativeClinicalRepository,
  c: Context,
  config: VidaasConfiguration | null,
) {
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
  const localUser = users.find((user) => user.id === active.user.id);
  if (!localUser) throw new AppError("Identidade indisponível.", 403);
  const localIdentity = localUser.signingIdentity;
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
    identityDigest: localIdentity ? r.context.intent(localIdentity) : null,
    profileRevision: localUser.documentProfileRevision ?? localUser.updatedAt,
    professionalProfile: localUser.professionalDocumentProfile ?? null,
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

export type Owner = ReturnType<typeof authority>;

export function source(
  r: NativeClinicalRepository,
  kind: SigningSourceKind,
  id: string,
  updatedAt: string,
  expectedSourceHead: string,
  patientId: string,
  owner: Owner,
) {
  const record = r.context.require(kind, id);
  const entity = record.entity;
  if (
    entity.updatedAt !== updatedAt ||
    expectedSourceHead !== record.revision.head ||
    entity.patientId !== patientId
  )
    throw new AppError("O paciente ou a versão do documento mudou.", 409);
  const patient = r.context.patient(entity.patientId);
  if (
    kind === "consultation" &&
    (r.context.vault.readStreamConflict(record.streamId) ||
      r.context.vault.readStreamConflict(patient.id))
  )
    throw new AppError(
      "Há versões divergentes do atendimento ou da identificação do paciente. Resolva o conflito antes de assinar.",
      409,
    );
  const consultation = kind === "consultation" ? r.encounters.signingSnapshot(id) : undefined;
  const approved =
    kind === "consultation"
      ? undefined
      : readApprovedDocument(r.context, { kind, sourceId: id, expectedSourceHead, patientId });
  if (approved) {
    const issue = approved.issue;
    const identity = issue.identity;
    const issuer = identity.issuer;
    if (
      issue.mode !== "electronic_candidate" ||
      identity.kind !== "complete" ||
      issuer.userId !== owner.userId ||
      issuer.name !== owner.name ||
      issuer.profileRevision !== owner.profileRevision ||
      issuer.signingIdentityDigest !== owner.identityDigest ||
      r.context.intent(issuer.professionalProfile) !== r.context.intent(owner.professionalProfile)
    )
      throw new AppError("Revise a emissão com a identidade atual do médico signatário.", 409);
    if (identity.attestation.patientDemographicsHead !== patient.revision.head)
      throw new AppError(
        "O cadastro conferido do paciente mudou. Revise novamente a emissão.",
        409,
      );
    if (kind === "prescription") {
      const prescription = r.context.require("prescription", id).entity;
      requirePrescriptionDelivery(prescription, "electronic", new Date().toISOString());
      requirePrescriptionClinicalOutput(r.context, prescription);
    }
    if (
      issue.layout &&
      r.context.require("letterhead", issue.layout.letterheadId).revision.head !==
        issue.layout.sourceHead
    )
      throw new AppError("O timbrado aprovado mudou. Revise novamente a emissão.", 409);
  }
  const clinicalHead = r.context.clinicalSourceHead(record);
  const existing = r.context
    .list("patientDocument", entity.patientId)
    .find(
      (d) =>
        d.entity.signedPdf?.sourceKind === kind &&
        d.entity.signedPdf.sourceId === id &&
        (d.entity.signedPdf.sourceHead === clinicalHead ||
          d.entity.signedPdf.sourceHead === record.revision.head),
    );
  if (existing) throw new AppError("Esta versão já possui um PDF assinado.", 409);
  return {
    patientId: entity.patientId,
    approved,
    consultationId: "consultationId" in entity ? entity.consultationId : id,
    previousSignedPdfSha256: consultation?.previousSignedPdfSha256,
    previousSourceHead: consultation?.previousSourceHead,
    head: clinicalHead,
    patientHead: patient.revision.head,
  };
}

export type Snapshot = ReturnType<typeof source>;

export function sourceLines(
  r: NativeClinicalRepository,
  snapshot: Snapshot,
  id: string,
  owner: Owner,
): { lines: ClinicalPdfPart[]; options: ClinicalPdfOptions } {
  const approved = snapshot.approved;
  if (approved) {
    const presentation = reviewedDocumentPresentation(r.context, approved);
    return {
      lines: [presentation.title, ...presentation.lines],
      options: { logoDataUrl: presentation.logoDataUrl, marginMm: presentation.marginMm },
    };
  }
  const { encounter } = r.encounters.signingSnapshot(id);
  const patient = r.context.patient(encounter.patientId);
  const lines: ClinicalPdfPart[] = [
    snapshot.previousSignedPdfSha256
      ? "Adendo de atendimento — registro clínico interno"
      : "Atendimento concluído — registro clínico interno",
    "Paciente (identificação na revisão para assinatura): " + patient.fullName,
    "CPF: " + patient.documentId,
    "Nascimento: " + patient.dateOfBirth,
    "Médico responsável pela versão concluída, revisão e assinatura: " +
      owner.name +
      " - " +
      owner.crm,
    encounter.title,
    "Data do atendimento: " + encounter.consultationDate,
    "Início: " + encounter.startedAt,
    "Conclusão: " + encounter.completedAt,
    "Identificador da revisão: " + snapshot.head,
    ...(snapshot.previousSignedPdfSha256
      ? [
          "PDF anterior (SHA-256): " + snapshot.previousSignedPdfSha256,
          "Revisão anterior: " + snapshot.previousSourceHead,
        ]
      : []),
    "",
    "Motivo: " + encounter.reasonForEncounter,
    { richText: encounter.richTextContentJson },
    "Avaliação: " + encounter.assessment,
    "Conduta: " + encounter.plan,
    ...r.context
      .list("patientDocument", encounter.patientId)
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
  ];
  return { lines, options: {} };
}

export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const trustHash = (trust: VidaasConfiguration["trust"]) =>
  trust
    ? JSON.stringify([
        trust.roots.map(digest),
        trust.intermediates.map(digest),
        trust.crls.map(digest),
      ])
    : "";

// Compare OAuth metadata and credentials directly, independently of certificate-trust hashes.
export function oauthMetadata(config: VidaasConfiguration | null): string {
  const oauth = config?.birdid ?? config?.safeid;
  return oauth
    ? JSON.stringify([oauth.provider ?? "birdid", oauth.clientId, oauth.callbackUri])
    : "";
}

export function oauthSecret(config: VidaasConfiguration | null): Buffer | null {
  const oauth = config?.birdid ?? config?.safeid;
  return oauth ? Buffer.from(oauth.clientSecret, "utf8") : null;
}

export function sameOAuthSecret(
  config: VidaasConfiguration | null,
  previous: Buffer | null,
): boolean {
  const current = oauthSecret(config);
  try {
    if (!current || !previous) return current === previous;
    return current.length === previous.length && timingSafeEqual(current, previous);
  } finally {
    current?.fill(0);
  }
}

export const isRemote = (mode: ClinicalSigningProvider) =>
  mode === "vidaas" || mode === "birdid" || mode === "safeid";

export const sessionKey = (owner: Owner) =>
  JSON.stringify([owner.vaultId, owner.deviceId, owner.userId, owner.sessionId]);

export function cloudEligible(owner: Owner): boolean {
  return Boolean(
    (owner.binding || owner.cloudEnrollment) &&
    owner.crm &&
    (!owner.localIdentity ||
      (owner.localIdentity.crm === owner.crm &&
        (!owner.binding || owner.localIdentity.cpf === owner.binding.cpf))),
  );
}

export type Attempt = {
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
  sourceOrigin: "clinical_record";
  previewSha256?: string;
  previewPresented?: boolean;
  cancelled?: boolean;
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

export const localPadesInput = Schema.Union([
  Schema.Struct({
    provider: Schema.Literal("windows"),
    reviewed: Schema.Literal(true),
    previewSha256: Schema.optionalKey(Schema.String),
    fingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  }),
  Schema.Struct({
    provider: Schema.Literal("a1"),
    reviewed: Schema.Literal(true),
    previewSha256: Schema.optionalKey(Schema.String),
    password: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    pkcs12Base64: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1398104)),
    ),
  }),
  Schema.Struct({
    provider: Schema.Literal("pkcs11"),
    reviewed: Schema.Literal(true),
    previewSha256: Schema.optionalKey(Schema.String),
    password: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
]);

export async function signLocalPades(
  local: LocalSigningAdapter,
  prepared: Prepared,
  cpf: string,
  input: typeof localPadesInput.Type,
  checkAccess: () => Promise<unknown>,
) {
  const cert =
    input.provider === "windows"
      ? (await local.list(input.fingerprint)).find((item) => item.fingerprint === input.fingerprint)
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

export function archiveSignedDocument(
  r: NativeClinicalRepository,
  current: Owner,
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
) {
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
      previewSha256: a.previewSha256,
      ...(a.snapshot.approved ? { issueReviewDigest: a.snapshot.approved.issue.reviewDigest } : {}),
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
  const detachedSignature =
    detached && detachedCms
      ? {
          id: detached.id,
          sha256: digest(detachedCms),
          sizeBytes: detachedCms.length,
          mimeType: "application/pkcs7-signature" as const,
        }
      : undefined;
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
      ...(a.previewSha256 ? { previewSha256: a.previewSha256 } : {}),
      ...(a.snapshot.approved ? { issueReviewDigest: a.snapshot.approved.issue.reviewDigest } : {}),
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
      ...(detachedSignature
        ? { detachedSignatureDocumentId: detachedSignature.id, detachedSignature }
        : {}),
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
    sourceHead: a.snapshot.head,
    ...(detachedSignature
      ? { detachedSignatureDocumentId: detachedSignature.id, detachedSignature }
      : {}),
  };
}
