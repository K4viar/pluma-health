import { Schema, Struct } from "effect";
import { createPatientInputSchema } from "./clinical/patient";
import { maxPatientDocumentBytes, patientDocumentSchema } from "./clinical/patient-document";
import { calendarDateSchema, idSchema, isoDateTimeSchema } from "./shared";

const hexSha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const revisionHead = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));

export const patientImportFormatSchema = Schema.Literals(["csv", "json"]);
export type PatientImportFormat = Schema.Schema.Type<typeof patientImportFormatSchema>;

export const patientImportFieldKeySchema = Schema.Literals([
  "fullName",
  "cpf",
  "birthDate",
  "sex",
  "phone",
  "email",
  "address",
  "notes",
]);
export type PatientImportFieldKey = Schema.Schema.Type<typeof patientImportFieldKeySchema>;

export const patientImportMappingSchema = Schema.Record(
  patientImportFieldKeySchema,
  Schema.String.check(Schema.isMaxLength(120)),
);
export type PatientImportMapping = Schema.Schema.Type<typeof patientImportMappingSchema>;

const mappingColumnNameSchema = Schema.String.check(Schema.isMaxLength(120));

export const patientImportMappingOverrideSchema = Schema.Struct({
  fullName: Schema.optionalKey(mappingColumnNameSchema),
  cpf: Schema.optionalKey(mappingColumnNameSchema),
  birthDate: Schema.optionalKey(mappingColumnNameSchema),
  sex: Schema.optionalKey(mappingColumnNameSchema),
  phone: Schema.optionalKey(mappingColumnNameSchema),
  email: Schema.optionalKey(mappingColumnNameSchema),
  address: Schema.optionalKey(mappingColumnNameSchema),
  notes: Schema.optionalKey(mappingColumnNameSchema),
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientImportMappingOverride = Schema.Schema.Type<
  typeof patientImportMappingOverrideSchema
>;

const hasImportContent = (input: {
  readonly content?: string | undefined;
  readonly contentBase64?: string | undefined;
}) =>
  (input.content !== undefined) !== (input.contentBase64 !== undefined)
    ? undefined
    : "Informe exatamente um entre content ou contentBase64.";

export const patientImportPreviewInputSchema = Schema.Struct({
  format: patientImportFormatSchema,
  content: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2 * 1024 * 1024)),
  ),
  contentBase64: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(3 * 1024 * 1024)),
  ),
  mapping: Schema.optionalKey(patientImportMappingOverrideSchema),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(Schema.makeFilter(hasImportContent));
export type PatientImportPreviewInput = Schema.Schema.Type<typeof patientImportPreviewInputSchema>;

export const patientImportRowStatusSchema = Schema.Literals([
  "ready",
  "duplicate_cpf",
  "homonym_warning",
  "invalid",
]);
export type PatientImportRowStatus = Schema.Schema.Type<typeof patientImportRowStatusSchema>;

export const patientImportMatchSchema = Schema.Struct({
  patientId: idSchema,
  fullName: Schema.String,
  birthDate: Schema.NullOr(Schema.String),
  cpfMasked: Schema.NullOr(Schema.String),
  matchKind: Schema.Literals(["cpf", "homonym"]),
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientImportMatch = Schema.Schema.Type<typeof patientImportMatchSchema>;

export const patientImportPreviewRowSchema = Schema.Struct({
  rowIndex: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  status: patientImportRowStatusSchema,
  normalized: Schema.NullOr(createPatientInputSchema),
  errors: Schema.Array(Schema.String).pipe(Schema.mutable),
  matches: Schema.Array(patientImportMatchSchema).pipe(Schema.mutable),
  sourceSummary: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientImportPreviewRow = Schema.Schema.Type<typeof patientImportPreviewRowSchema>;

export const patientImportPreviewOutputSchema = Schema.Struct({
  format: patientImportFormatSchema,
  detectedColumns: Schema.Array(Schema.String).pipe(Schema.mutable),
  appliedMapping: patientImportMappingSchema,
  previewDigest: hexSha256,
  sourceSha256: hexSha256,
  totalRows: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  counts: Schema.Struct({
    ready: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    duplicateCpf: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    homonymWarning: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    invalid: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  }).mapFields(Struct.map(Schema.mutableKey)),
  rows: Schema.Array(patientImportPreviewRowSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientImportPreviewOutput = Schema.Schema.Type<
  typeof patientImportPreviewOutputSchema
>;

export const patientImportResolutionActionSchema = Schema.Literals(["create", "skip"]);
export type PatientImportResolutionAction = Schema.Schema.Type<
  typeof patientImportResolutionActionSchema
>;

export const patientImportRowResolutionSchema = Schema.Struct({
  rowIndex: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  action: patientImportResolutionActionSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const patientImportApplyInputSchema = Schema.Struct({
  batchRequestId: idSchema,
  format: patientImportFormatSchema,
  content: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2 * 1024 * 1024)),
  ),
  contentBase64: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(3 * 1024 * 1024)),
  ),
  mapping: Schema.optionalKey(patientImportMappingOverrideSchema),
  expectedPreviewDigest: hexSha256,
  resolutions: Schema.Array(patientImportRowResolutionSchema).pipe(Schema.mutable),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(Schema.makeFilter(hasImportContent));
export type PatientImportApplyInput = Schema.Schema.Type<typeof patientImportApplyInputSchema>;

export const patientImportApplyRowResultSchema = Schema.Struct({
  rowIndex: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  outcome: Schema.Literals(["created", "replayed", "skipped", "failed"]),
  patientId: Schema.optionalKey(idSchema),
  reason: Schema.optionalKey(Schema.String),
  rowRequestId: Schema.optionalKey(idSchema),
  rowSha256: Schema.optionalKey(hexSha256),
  decision: Schema.optionalKey(Schema.Literals(["create", "skip", "blocked"])),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientImportApplyOutputSchema = Schema.Struct({
  receiptVersion: Schema.optionalKey(Schema.Literal(2)),
  batchRequestId: idSchema,
  sourceSha256: hexSha256,
  expectedPreviewDigest: Schema.optionalKey(hexSha256),
  resolutionsSha256: Schema.optionalKey(hexSha256),
  createdCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  replayedCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  skippedCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  failedCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  results: Schema.Array(patientImportApplyRowResultSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientImportApplyOutput = Schema.Schema.Type<typeof patientImportApplyOutputSchema>;

export const historicalPdfIdentitySummarySchema = Schema.Struct({
  patientId: idSchema,
  fullName: Schema.String,
  dateOfBirth: Schema.String,
  cpfMasked: Schema.String,
  patientHead: revisionHead,
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfIdentitySummary = Schema.Schema.Type<
  typeof historicalPdfIdentitySummarySchema
>;

export const historicalPdfImportPreviewInputSchema = Schema.Struct({
  patientId: idSchema,
  consultationId: Schema.optionalKey(Schema.NullOr(idSchema)),
  title: Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  fileName: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  originLabel: Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  externalReference: Schema.optionalKey(Schema.Trim.check(Schema.isMaxLength(200))),
  originalDocumentDate: Schema.optionalKey(calendarDateSchema),
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  sizeBytes: Schema.Finite.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(maxPatientDocumentBytes),
  ),
  contentBase64: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(14 * 1024 * 1024)),
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfImportPreviewInput = Schema.Schema.Type<
  typeof historicalPdfImportPreviewInputSchema
>;

export const historicalPdfImportPreviewOutputSchema = Schema.Struct({
  previewDigest: hexSha256,
  sha256: hexSha256,
  sizeBytes: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  fileName: Schema.String,
  title: Schema.String,
  originLabel: Schema.String,
  externalReference: Schema.optionalKey(Schema.String),
  originalDocumentDate: Schema.optionalKey(calendarDateSchema),
  patient: historicalPdfIdentitySummarySchema,
  verificationStatus: Schema.Literal("pending_external_verification"),
  verificationNotice: Schema.String,
  duplicateDocumentId: Schema.NullOr(idSchema),
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfImportPreviewOutput = Schema.Schema.Type<
  typeof historicalPdfImportPreviewOutputSchema
>;

export const historicalPdfImportCommitInputSchema = Schema.Struct({
  requestId: idSchema,
  expectedPreviewDigest: hexSha256,
  expectedPatientHead: revisionHead,
  confirmIdentityAndPendingVerification: Schema.Literal(true),
  patientId: idSchema,
  consultationId: Schema.optionalKey(Schema.NullOr(idSchema)),
  title: Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  fileName: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  originLabel: Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  externalReference: Schema.optionalKey(Schema.Trim.check(Schema.isMaxLength(200))),
  originalDocumentDate: Schema.optionalKey(calendarDateSchema),
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  sizeBytes: Schema.Finite.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(maxPatientDocumentBytes),
  ),
  contentBase64: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(14 * 1024 * 1024)),
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfImportCommitInput = Schema.Schema.Type<
  typeof historicalPdfImportCommitInputSchema
>;

export const historicalPdfImportCommitOutputSchema = Schema.Struct({
  replayed: Schema.Boolean,
  patientDocument: patientDocumentSchema,
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfImportCommitOutput = Schema.Schema.Type<
  typeof historicalPdfImportCommitOutputSchema
>;

export const historicalPdfReassociatePreviewInputSchema = Schema.Struct({
  targetPatientId: idSchema,
  reason: Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfReassociatePreviewInput = Schema.Schema.Type<
  typeof historicalPdfReassociatePreviewInputSchema
>;

export const historicalPdfReassociatePreviewOutputSchema = Schema.Struct({
  previewDigest: hexSha256,
  documentId: idSchema,
  documentHead: revisionHead,
  sha256: hexSha256,
  title: Schema.String,
  fileName: Schema.String,
  sourcePatient: historicalPdfIdentitySummarySchema,
  targetPatient: historicalPdfIdentitySummarySchema,
  duplicateInTargetDocumentId: Schema.NullOr(idSchema),
  verificationStatus: Schema.Literal("pending_external_verification"),
  reason: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfReassociatePreviewOutput = Schema.Schema.Type<
  typeof historicalPdfReassociatePreviewOutputSchema
>;

export const historicalPdfReassociateCommitInputSchema = Schema.Struct({
  requestId: idSchema,
  targetPatientId: idSchema,
  expectedPreviewDigest: hexSha256,
  expectedDocumentHead: revisionHead,
  expectedSourcePatientHead: revisionHead,
  expectedTargetPatientHead: revisionHead,
  reason: Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
  confirmIdentityChange: Schema.Literal(true),
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfReassociateCommitInput = Schema.Schema.Type<
  typeof historicalPdfReassociateCommitInputSchema
>;

export const historicalPdfReassociateCommitOutputSchema = Schema.Struct({
  replayed: Schema.Boolean,
  supersededDocumentId: idSchema,
  patientDocument: patientDocumentSchema,
  reassociatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));
export type HistoricalPdfReassociateCommitOutput = Schema.Schema.Type<
  typeof historicalPdfReassociateCommitOutputSchema
>;
