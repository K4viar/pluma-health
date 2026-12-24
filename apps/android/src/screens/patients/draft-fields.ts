import { Schema } from "effect";
import { idSchema, isoDateTimeSchema } from "@pluma/contracts/shared";
const nullableId = Schema.NullOr(idSchema);
const editing = {
  editingId: Schema.optional(nullableId),
  editingUpdatedAt: Schema.optional(Schema.NullOr(isoDateTimeSchema)),
};
export const prescriptionDraftFields = Schema.Struct({
  ...editing,
  form: Schema.Struct({
    requestId: idSchema,
    patientId: idSchema,
    consultationId: nullableId,
    outsideEncounterReason: Schema.NullOr(Schema.String),
    notes: Schema.String,
    medications: Schema.Array(
      Schema.Struct({
        medicationName: Schema.String,
        dosage: Schema.String,
        route: Schema.String,
        frequency: Schema.String,
        duration: Schema.String,
        quantity: Schema.String,
        instructions: Schema.String,
        draftId: Schema.optional(Schema.String),
      }),
    ).pipe(Schema.mutable),
  }),
});
export const examDraftFields = Schema.Struct({
  ...editing,
  requestId: idSchema,
  recordConsultationId: nullableId,
  exams: Schema.String,
  clinicalIndication: Schema.String,
  notes: Schema.String,
  outsideEncounterReason: Schema.String,
});
export const certificateDraftFields = Schema.Struct({
  ...editing,
  form: Schema.Struct({
    requestId: idSchema,
    patientId: idSchema,
    consultationId: nullableId,
    outsideEncounterReason: Schema.NullOr(Schema.String),
    certificateType: Schema.Literals(["attendance", "medical_leave", "fitness", "other"]),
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
