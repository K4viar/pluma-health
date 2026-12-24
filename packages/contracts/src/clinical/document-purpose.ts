import { Schema, Struct } from "effect";
import { idSchema } from "../shared";
import { prescriptionMedicationSchema } from "./prescription";
import { encounterDocumentKindSchema, richTextNodeSchema } from "./encounter-documents";
import {
  certificatePurposeSchema,
  certificateTypeSchema,
  examRequestPurposeSchema,
  prescriptionPurposeSchema,
  richDocumentPurposeSchema,
} from "./document-purpose-fields";
export * from "./document-purpose-fields";

const outsideEncounterReason = Schema.NullOr(Schema.String.check(Schema.isMaxLength(1000)));
const notes = Schema.String.check(Schema.isMaxLength(4000));
export const prescriptionDocumentContentSchema = Schema.Struct({
  kind: Schema.Literal("prescription"),
  purpose: prescriptionPurposeSchema,
  medications: Schema.Array(prescriptionMedicationSchema)
    .pipe(Schema.mutable)
    .check(Schema.isMinLength(1)),
  notes,
  outsideEncounterReason,
}).mapFields(Struct.map(Schema.mutableKey));
export const examRequestDocumentContentSchema = Schema.Struct({
  kind: Schema.Literal("examRequest"),
  purpose: examRequestPurposeSchema,
  requestedExams: Schema.Array(Schema.String.check(Schema.isMaxLength(200))).pipe(Schema.mutable),
  clinicalIndication: Schema.String.check(Schema.isMaxLength(2000)),
  notes,
  outsideEncounterReason,
}).mapFields(Struct.map(Schema.mutableKey));
export const certificateDocumentContentSchema = Schema.Struct({
  kind: Schema.Literal("medicalCertificate"),
  purpose: certificatePurposeSchema,
  certificateType: certificateTypeSchema,
  body: Schema.String.check(Schema.isMaxLength(8000)),
  startDate: Schema.NullOr(Schema.String),
  durationDays: Schema.NullOr(Schema.Int),
  outsideEncounterReason,
}).mapFields(Struct.map(Schema.mutableKey));
export const richDocumentContentSchema = Schema.Struct({
  kind: Schema.Literal("encounterDocument"),
  purpose: richDocumentPurposeSchema,
  title: Schema.String.check(Schema.isMaxLength(200)),
  documentKind: encounterDocumentKindSchema,
  templateId: Schema.NullOr(idSchema),
  contentJson: richTextNodeSchema,
}).mapFields(Struct.map(Schema.mutableKey));
export const documentContentSchema = Schema.Union([
  prescriptionDocumentContentSchema,
  examRequestDocumentContentSchema,
  certificateDocumentContentSchema,
  richDocumentContentSchema,
]);
export type DocumentContent = typeof documentContentSchema.Type;
export type CertificateDocumentContent = typeof certificateDocumentContentSchema.Type;
export type ExamRequestDocumentContent = typeof examRequestDocumentContentSchema.Type;
export type RichDocumentContent = typeof richDocumentContentSchema.Type;
