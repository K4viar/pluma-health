import { documentReuseSourceSchema } from "@pluma/contracts/clinical/document-review";
import { Schema } from "effect";
import { medicationDraftFields } from "@pluma/client-runtime/rx-editor";
import { idSchema, isoDateTimeSchema } from "@pluma/contracts/shared";
import {
  certificatePurposeDraftSchema,
  certificateTypeSchema,
  examRequestPurposeSchema,
} from "@pluma/contracts/clinical/document-purpose-fields";
const nullableId = Schema.NullOr(idSchema);
const editing = {
  editingId: Schema.optional(nullableId),
  editingUpdatedAt: Schema.optional(Schema.NullOr(isoDateTimeSchema)),
};
export const prescriptionDraftFields = Schema.Struct({
  reuseSource: Schema.optionalKey(documentReuseSourceSchema),
  ...editing,
  form: Schema.Struct({
    requestId: idSchema,
    patientId: idSchema,
    consultationId: nullableId,
    outsideEncounterReason: Schema.NullOr(Schema.String),
    notes: Schema.String,
    medications: Schema.Array(medicationDraftFields)
      .pipe(Schema.mutable)
      .check(Schema.isMinLength(1)),
  }),
});
export const examDraftFields = Schema.Struct({
  reuseSource: Schema.optionalKey(documentReuseSourceSchema),
  ...editing,
  editingSourceHead: Schema.optionalKey(Schema.NullOr(Schema.String)),
  purpose: Schema.optionalKey(examRequestPurposeSchema),
  requestId: idSchema,
  recordConsultationId: nullableId,
  exams: Schema.String,
  clinicalIndication: Schema.String,
  notes: Schema.String,
  outsideEncounterReason: Schema.String,
});
export const certificateDraftFields = Schema.Struct({
  ...editing,
  editingSourceHead: Schema.optionalKey(Schema.NullOr(Schema.String)),
  form: Schema.Struct({
    requestId: idSchema,
    patientId: idSchema,
    consultationId: nullableId,
    outsideEncounterReason: Schema.NullOr(Schema.String),
    certificateType: certificateTypeSchema,
    purpose: Schema.optionalKey(certificatePurposeDraftSchema),
    body: Schema.String,
    startDate: Schema.NullOr(Schema.String),
    durationDays: Schema.NullOr(Schema.Finite),
    daysText: Schema.optional(Schema.String),
  }),
});
export const vitalDraftFields = Schema.Struct({
  requestId: idSchema,
  form: Schema.Struct({
    bloodPressure: Schema.String,
    heartRateBpm: Schema.String,
    respiratoryRateBpm: Schema.String,
    weightKg: Schema.String,
    heightCm: Schema.String,
    temperatureC: Schema.String,
    oxygenSaturationPercent: Schema.String,
    notes: Schema.String,
  }),
});
