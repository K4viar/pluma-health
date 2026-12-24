import { hasUpdateFields, withFieldDefault } from "../schema";
import { Struct, Schema } from "effect";
import { NativeRevisionSchema } from "../native-patient";
import { idSchema, isoDateTimeSchema } from "../shared";

import { recordedReviewSchema } from "./safety";

export const clinicalSummarySchema = Schema.Struct({
  safetyNarrativeRevisions: Schema.optionalKey(
    Schema.Struct({
      allergy: Schema.optionalKey(isoDateTimeSchema),
      medication: Schema.optionalKey(isoDateTimeSchema),
    }),
  ),
  safetyReviews: Schema.optionalKey(
    Schema.Struct({
      allergy: Schema.optionalKey(recordedReviewSchema),
      medication: Schema.optionalKey(recordedReviewSchema),
    }),
  ),
  patientId: idSchema,
  activeProblems: Schema.String,
  allergies: Schema.String,
  currentMedications: Schema.String,
  relevantHistory: Schema.String,
  importantNotes: Schema.String,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

const clinicalSummaryUpdate = Schema.Struct({
  expectedUpdatedAt: isoDateTimeSchema,
  activeProblems: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  allergies: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  currentMedications: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  relevantHistory: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  importantNotes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
});
export const upsertClinicalSummaryInputSchema = clinicalSummaryUpdate.check(
  Schema.makeFilter(
    (value) => hasUpdateFields(clinicalSummaryUpdate.fields, value, "expectedUpdatedAt"),
    { message: "Informe ao menos um campo para atualizar" },
  ),
);

export const clinicalSummaryOutputSchema = Schema.Struct({
  clinicalSummary: clinicalSummarySchema,
}).mapFields(Struct.map(Schema.mutableKey));

const respiratoryRateBpm = Schema.NullOr(
  Schema.Finite.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(4),
    Schema.isLessThanOrEqualTo(120),
  ),
);

export const vitalSignsSchema = Schema.Struct({
  id: idSchema,
  patientId: idSchema,
  consultationId: Schema.NullOr(idSchema),
  takenAt: isoDateTimeSchema,
  bloodPressure: Schema.String,
  heartRateBpm: Schema.NullOr(Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0))),
  respiratoryRateBpm: Schema.optional(respiratoryRateBpm),
  weightKg: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
  heightCm: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
  bmi: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
  temperatureC: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
  oxygenSaturationPercent: Schema.NullOr(
    Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)),
  ),
  notes: Schema.String,
  createdAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createVitalSignsInputSchema = Schema.Struct({
  expectedDraftRevision: Schema.optional(Schema.NullOr(idSchema)),
  requestId: Schema.optional(idSchema),
  patientId: idSchema,
  consultationId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  takenAt: Schema.optional(isoDateTimeSchema),
  bloodPressure: withFieldDefault(Schema.String.check(Schema.isMaxLength(40)), () => ""),
  heartRateBpm: withFieldDefault(
    Schema.NullOr(Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0))),
    () => null,
  ),
  respiratoryRateBpm: withFieldDefault(respiratoryRateBpm, () => null),
  weightKg: withFieldDefault(
    Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
    () => null,
  ),
  heightCm: withFieldDefault(
    Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
    () => null,
  ),
  temperatureC: withFieldDefault(
    Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
    () => null,
  ),
  oxygenSaturationPercent: withFieldDefault(
    Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100))),
    () => null,
  ),
  notes: withFieldDefault(Schema.String.check(Schema.isMaxLength(1000)), () => ""),
}).mapFields(Struct.map(Schema.mutableKey));

export const correctVitalSignsInputSchema = Schema.Struct({
  requestId: idSchema,
  expectedRevision: NativeRevisionSchema.fields.version,
  reason: Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
  takenAt: Schema.optionalKey(isoDateTimeSchema),
  bloodPressure: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(40))),
  heartRateBpm: Schema.optionalKey(vitalSignsSchema.fields.heartRateBpm),
  respiratoryRateBpm: Schema.optionalKey(respiratoryRateBpm),
  weightKg: Schema.optionalKey(vitalSignsSchema.fields.weightKg),
  heightCm: Schema.optionalKey(vitalSignsSchema.fields.heightCm),
  temperatureC: Schema.optionalKey(vitalSignsSchema.fields.temperatureC),
  oxygenSaturationPercent: Schema.optionalKey(vitalSignsSchema.fields.oxygenSaturationPercent),
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
}).check(
  Schema.makeFilter(
    ({ requestId: _id, expectedRevision: _rev, reason: _why, ...fields }) =>
      Object.keys(fields).length > 0,
    { message: "Informe ao menos uma alteração na aferição." },
  ),
);

export type CorrectVitalSignsInput = typeof correctVitalSignsInputSchema.Type;
export const versionedVitalSignsSchema = vitalSignsSchema.pipe(
  Schema.fieldsAssign({ revision: NativeRevisionSchema.fields.version }),
);
export type VersionedVitalSigns = typeof versionedVitalSignsSchema.Type;
// Older hubs and chart exports do not expose a clinical revision. Show their
// values, but never guess revision 1 or allow an unversioned correction.
export const vitalSignsViewSchema = vitalSignsSchema.pipe(
  Schema.fieldsAssign({ revision: Schema.optionalKey(NativeRevisionSchema.fields.version) }),
);

export function hasVitalRevision(
  measurement: typeof vitalSignsViewSchema.Type,
): measurement is VersionedVitalSigns {
  return typeof measurement.revision === "number";
}

export const vitalSignsListOutputSchema = Schema.Struct({
  vitalSigns: Schema.Array(vitalSignsViewSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export const vitalSignsOutputSchema = Schema.Struct({ vitalSigns: vitalSignsViewSchema }).mapFields(
  Struct.map(Schema.mutableKey),
);

export const correctedVitalSignsOutputSchema = Schema.Struct({
  vitalSigns: versionedVitalSignsSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const consultationTemplateSchema = Schema.Struct({
  id: idSchema,
  title: Schema.String,
  contentJson: Schema.Record(Schema.String, Schema.Unknown),
  createdAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const consultationTemplateListOutputSchema = Schema.Struct({
  templates: Schema.Array(consultationTemplateSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type ClinicalSummary = Schema.Schema.Type<typeof clinicalSummarySchema>;
export type UpsertClinicalSummaryInput = Schema.Schema.Type<
  typeof upsertClinicalSummaryInputSchema
>;
export type VitalSigns = Schema.Schema.Type<typeof vitalSignsSchema>;
export type CreateVitalSignsInput = Omit<
  Schema.Schema.Type<typeof createVitalSignsInputSchema>,
  "respiratoryRateBpm"
> &
  Pick<typeof createVitalSignsInputSchema.Encoded, "respiratoryRateBpm">;
export type ConsultationTemplate = Schema.Schema.Type<typeof consultationTemplateSchema>;
