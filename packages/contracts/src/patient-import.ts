import { Schema, Struct } from "effect";
import { createPatientInputSchema } from "./clinical/patient";
import { idSchema } from "./shared";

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

export const patientImportPreviewInputSchema = Schema.Struct({
  format: patientImportFormatSchema,
  content: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2 * 1024 * 1024)),
  mapping: Schema.optionalKey(patientImportMappingSchema),
}).mapFields(Struct.map(Schema.mutableKey));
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
  previewDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  sourceSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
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
  content: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2 * 1024 * 1024)),
  mapping: Schema.optionalKey(patientImportMappingSchema),
  expectedPreviewDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  resolutions: Schema.Array(patientImportRowResolutionSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientImportApplyInput = Schema.Schema.Type<typeof patientImportApplyInputSchema>;

export const patientImportApplyRowResultSchema = Schema.Struct({
  rowIndex: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  outcome: Schema.Literals(["created", "replayed", "skipped", "failed"]),
  patientId: Schema.optionalKey(idSchema),
  reason: Schema.optionalKey(Schema.String),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientImportApplyOutputSchema = Schema.Struct({
  batchRequestId: idSchema,
  sourceSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  createdCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  replayedCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  skippedCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  failedCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  results: Schema.Array(patientImportApplyRowResultSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientImportApplyOutput = Schema.Schema.Type<typeof patientImportApplyOutputSchema>;
