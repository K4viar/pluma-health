import { withFieldDefault } from "../schema";
import { Struct, Schema } from "effect";
import { calendarDateSchema, idSchema, isoDateTimeSchema } from "../shared";

export const patientDocumentFileFormats = {
  "application/pdf": [],
  "image/gif": [],
  "image/jpeg": [],
  "image/png": [],
  "image/webp": [],
  "text/csv": [".csv"],
  "text/plain": [".txt"],
  "application/pkcs7-signature": [".p7s"],
} as const;

export const maxPatientDocumentBytes = 10 * 1024 * 1024;

const uploadDocumentTypeSchema = Schema.Literals([
  "exam_result",
  "report",
  "image",
  "pdf",
  "other",
  "recording_consent",
]);

const patientDocumentTypeSchema = Schema.Union([
  uploadDocumentTypeSchema,
  Schema.Literal("consultation_audio"),
]);
export const ArchiveAudioFormat = Schema.Literals([
  "opus-12",
  "opus-16",
  "opus-24",
  "opus-32",
  "opus-64",
  "flac",
  "pcm",
]);
export type ArchiveAudioFormat = typeof ArchiveAudioFormat.Type;
const RetentionJustification = Schema.String.check(
  Schema.isMinLength(10),
  Schema.isMaxLength(500),
  Schema.makeFilter((value) => value.trim().length >= 10),
);
export const ArchiveRetention = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("indefinite"), justification: RetentionJustification }),
  Schema.Struct({
    mode: Schema.Literal("review"),
    reviewDate: calendarDateSchema,
    justification: RetentionJustification,
  }),
]);
export type ArchiveRetention = typeof ArchiveRetention.Type;
export const AudioArchiveGovernance = Schema.Struct({
  retention: ArchiveRetention,
  legalHold: Schema.NullOr(
    Schema.Struct({
      placedAt: isoDateTimeSchema,
      placedByUserId: Schema.String,
      reason: RetentionJustification,
    }),
  ),
});
export const AudioArchiveGovernanceInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("retention"),
    retention: ArchiveRetention,
    expectedUpdatedAt: isoDateTimeSchema,
    requestId: idSchema,
    reason: RetentionJustification,
  }),
  Schema.Struct({
    action: Schema.Literal("place-hold"),
    expectedUpdatedAt: isoDateTimeSchema,
    requestId: idSchema,
    reason: RetentionJustification,
  }),
  Schema.Struct({
    action: Schema.Literal("release-hold"),
    expectedUpdatedAt: isoDateTimeSchema,
    requestId: idSchema,
    reason: RetentionJustification,
  }),
]);
export type AudioArchiveGovernanceInput = typeof AudioArchiveGovernanceInput.Type;
export const AudioArchiveRequest = Schema.Struct({
  consentDocumentId: idSchema,
  format: ArchiveAudioFormat,
  attested: Schema.Literal(true),
  retention: ArchiveRetention,
});
export type AudioArchiveRequest = typeof AudioArchiveRequest.Type;
const AudioArchiveMetadata = Schema.Struct({
  ...AudioArchiveRequest.fields,
  policyVersion: Schema.Literal(1),
  attestedAt: isoDateTimeSchema,
  streamId: idSchema,
  pcmBytes: Schema.Int.check(Schema.isGreaterThan(0)),
  pcmSha256: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  archiveSha256: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
});

export const signingSourceKind = Schema.Literals([
  "consultation",
  "encounterDocument",
  "prescription",
  "examRequest",
  "medicalCertificate",
]);
export type SigningSourceKind = typeof signingSourceKind.Type;
const hexDigest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const revisionDigest = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
export const DetachedSignatureArtifact = Schema.Struct({
  id: idSchema,
  sha256: hexDigest,
  sizeBytes: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(maxPatientDocumentBytes),
  ),
  mimeType: Schema.Literal("application/pkcs7-signature"),
});
export type DetachedSignatureArtifact = typeof DetachedSignatureArtifact.Type;
export const SignedClinicalPdf = Schema.Struct({
  provider: Schema.Literals([
    "vidaas",
    "birdid",
    "safeid",
    "windows",
    "serpro",
    "a1",
    "pkcs11",
    "externalPdf",
    "externalProvider",
  ]),
  policyOid: Schema.Literals([
    "2.16.76.1.7.1.11.1.3",
    "2.16.76.1.7.1.1.2.2",
    "2.16.76.1.7.1.1.2.3",
  ]),
  detachedSignatureDocumentId: Schema.optionalKey(idSchema),
  detachedSignature: Schema.optionalKey(DetachedSignatureArtifact),
  sourceOrigin: Schema.optionalKey(Schema.Literals(["clinical_record", "external_reviewed"])),
  issueReviewDigest: Schema.optionalKey(revisionDigest),
  previewSha256: Schema.optionalKey(hexDigest),
  sourceKind: signingSourceKind,
  sourceId: idSchema,
  sourceHead: revisionDigest,
  sourceUpdatedAt: Schema.optionalKey(isoDateTimeSchema),
  patientHead: revisionDigest,
  previousSignedPdfSha256: Schema.optionalKey(hexDigest),
  previousSourceHead: Schema.optionalKey(revisionDigest),
  aiAssistanceDisclosed: Schema.optionalKey(Schema.Boolean),
  sha256: hexDigest,
  contentSha256: hexDigest,
  certificateSha256: hexDigest,
  evidenceDocumentId: idSchema,
  evidencePartDocumentIds: Schema.optionalKey(
    Schema.Array(idSchema).check(Schema.isMinLength(2), Schema.isMaxLength(100)),
  ),
  signerUserId: Schema.String,
  verifiedAt: isoDateTimeSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      !value.detachedSignature ||
      (value.provider === "serpro" &&
        value.detachedSignatureDocumentId === value.detachedSignature.id),
  ),
);
export const clinicalSigningProvider = Schema.Literals([
  "vidaas",
  "birdid",
  "safeid",
  "windows",
  "serpro",
  "a1",
  "pkcs11",
  "externalPdf",
]);
export type ClinicalSigningProvider = typeof clinicalSigningProvider.Type;
export const prepareClinicalSigningInput = Schema.Struct({
  provider: Schema.optionalKey(clinicalSigningProvider),
  cpf: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{11}$/u))),

  kind: signingSourceKind,
  sourceId: idSchema,
  expectedUpdatedAt: isoDateTimeSchema,
  expectedSourceHead: revisionDigest,
  patientId: idSchema,
  confirmIdentityBinding: Schema.optionalKey(Schema.Literal(true)),
  padesProfile: Schema.optionalKey(Schema.Literals(["pades-etsi", "pbad-pades"])),
  aiAssistanceDisclosed: Schema.optionalKey(Schema.Boolean),
});
export const clinicalSigningStatus = Schema.Struct({
  available: Schema.Boolean,
  vidaasRequiresCpf: Schema.optionalKey(Schema.Boolean),
  birdid: Schema.optionalKey(Schema.Boolean),
  birdidRequiresCpf: Schema.optionalKey(Schema.Boolean),
  safeid: Schema.optionalKey(Schema.Boolean),
  safeidRequiresCpf: Schema.optionalKey(Schema.Boolean),
  windows: Schema.optionalKey(Schema.Boolean),
  serpro: Schema.optionalKey(Schema.Boolean),
  a1: Schema.optionalKey(Schema.Boolean),
  pkcs11: Schema.optionalKey(Schema.Boolean),
  externalPdf: Schema.optionalKey(Schema.Boolean),
  bound: Schema.optionalKey(Schema.Boolean),
});
export const localSigningResponseTimeoutSeconds = 175;

export const clinicalSigningCertificates = Schema.Struct({
  certificates: Schema.Array(
    Schema.Struct({
      fingerprint: hexDigest,
      subject: Schema.String,
      expiresAt: isoDateTimeSchema,
    }),
  ),
});
export const clinicalSigningHash = Schema.Struct({ digest: Schema.String });
export const clinicalSigningPrepared = Schema.Struct({
  attemptId: idSchema,
  expiresAt: isoDateTimeSchema,
  sourceHead: revisionDigest,
  previewSha256: hexDigest,
});
export const clinicalSigningAuthorization = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("redirect"),
    authorizationUrl: Schema.String,
    credentialFormat: Schema.optionalKey(Schema.Literal("oauth")),
  }),
  Schema.Struct({
    kind: Schema.Literal("qr"),
    payload: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(400)),
  }),
]);
export type ClinicalSigningAuthorization = typeof clinicalSigningAuthorization.Type;
export const clinicalSigningPoll = Schema.Struct({
  status: Schema.Literals(["pending", "authorized", "denied"]),
});
export const clinicalSigningPreview = Schema.Struct({
  previewSha256: hexDigest,
  sizeBytes: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(maxPatientDocumentBytes),
  ),
  pdfBase64: Schema.String.check(Schema.isMaxLength(14 * 1024 * 1024)),
});
// The Settings diagnostic returns a fully signed fictitious PDF, not a clinical preview.
export const clinicalSigningSmokeOutput = Schema.Struct({
  pdfBase64: clinicalSigningPreview.fields.pdfBase64,
  sha256: hexDigest,
});
export const clinicalSigningCompleted = Schema.Struct({
  documentId: idSchema,
  sha256: hexDigest,
  sourceHead: revisionDigest,
  detachedSignatureDocumentId: Schema.optionalKey(idSchema),
  detachedSignature: Schema.optionalKey(DetachedSignatureArtifact),
});

export const HistoricalExternalPdfReassociationSource = Schema.Struct({
  documentId: idSchema,
  fromPatientId: idSchema,
  fromPatientHead: revisionDigest,
  reassociatedByUserId: Schema.String,
  reassociatedAt: isoDateTimeSchema,
  reason: Schema.String.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
});
export type HistoricalExternalPdfReassociationSource =
  typeof HistoricalExternalPdfReassociationSource.Type;

export const HistoricalExternalPdfSupersession = Schema.Struct({
  documentId: idSchema,
  toPatientId: idSchema,
  toPatientHead: revisionDigest,
  reassociatedByUserId: Schema.String,
  reassociatedAt: isoDateTimeSchema,
  reason: Schema.String.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
});
export type HistoricalExternalPdfSupersession = typeof HistoricalExternalPdfSupersession.Type;

export const HistoricalExternalPdfMetadata = Schema.Struct({
  kind: Schema.Literal("external_historical_pdf"),
  sha256: hexDigest,
  verificationStatus: Schema.Literal("pending_external_verification"),
  verificationNote: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  originLabel: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  externalReference: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  originalDocumentDate: Schema.optionalKey(calendarDateSchema),
  confirmedPatientHead: revisionDigest,
  confirmedIdentityDigest: hexDigest,
  previewDigest: hexDigest,
  importedByUserId: Schema.String,
  importedAt: isoDateTimeSchema,
  reassociatedFrom: Schema.optionalKey(HistoricalExternalPdfReassociationSource),
  supersededBy: Schema.optionalKey(HistoricalExternalPdfSupersession),
});
export type HistoricalExternalPdfMetadata = typeof HistoricalExternalPdfMetadata.Type;

export const patientDocumentSchema = Schema.Struct({
  id: idSchema,
  patientId: idSchema,
  consultationId: Schema.NullOr(idSchema),
  documentType: patientDocumentTypeSchema,
  audioArchive: Schema.optionalKey(AudioArchiveMetadata),
  signedPdf: Schema.optionalKey(SignedClinicalPdf),
  historicalExternalPdf: Schema.optionalKey(HistoricalExternalPdfMetadata),
  archiveGovernance: Schema.optionalKey(AudioArchiveGovernance),
  title: Schema.String,
  fileName: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  contentBase64: Schema.String,
  resultText: Schema.String,
  notes: Schema.String,
  createdByUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(
    Schema.makeFilter(
      (doc) =>
        !doc.historicalExternalPdf ||
        (!doc.signedPdf &&
          !doc.audioArchive &&
          !doc.archiveGovernance &&
          doc.documentType === "pdf" &&
          doc.mimeType === "application/pdf"),
      {
        message:
          "PDF histórico externo não pode ser marcado como documento assinado ICP-Brasil nem áudio arquivado.",
      },
    ),
  );

export const createPatientDocumentInputSchema = Schema.Struct({
  requestId: Schema.optional(idSchema),
  patientId: idSchema,
  consultationId: Schema.optional(Schema.NullOr(idSchema)),
  documentType: withFieldDefault(uploadDocumentTypeSchema, () => "other" as const),
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  fileName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  mimeType: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  sizeBytes: Schema.Finite.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(maxPatientDocumentBytes),
  ),
  contentBase64: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(14 * 1024 * 1024)),
  resultText: withFieldDefault(Schema.String.check(Schema.isMaxLength(8000)), () => ""),
  notes: withFieldDefault(Schema.String.check(Schema.isMaxLength(4000)), () => ""),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientDocumentListQuerySchema = Schema.Struct({
  patientId: idSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const patientDocumentOutputSchema = Schema.Struct({
  patientDocument: patientDocumentSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const patientDocumentReceiptOutputSchema = Schema.Struct({
  patientDocument: patientDocumentSchema.mapFields(Struct.pick(["id", "sizeBytes"])),
});

export const patientDocumentListOutputSchema = Schema.Struct({
  patientDocuments: Schema.Array(patientDocumentSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type PatientDocument = Schema.Schema.Type<typeof patientDocumentSchema>;
export type CreatePatientDocumentInput = Schema.Schema.Type<
  typeof createPatientDocumentInputSchema
>;
