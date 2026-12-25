import { withFieldDefault } from "../schema";
import { Struct, Schema } from "effect";
import { idSchema, isoDateTimeSchema, localDateSchema } from "../shared";
import { careCourseInputSchema, careCourseSchema } from "./care-plan";
import { documentHeadSchema } from "./document-identity";

const patientSafetyCategorySchema = Schema.Literals(["problem", "allergy", "medication", "alert"]);
const patientSafetyStatusSchema = Schema.Literals(["active", "inactive", "resolved"]);

export const patientSafetyEntrySchema = Schema.Struct({
  id: idSchema,
  patientId: idSchema,
  category: patientSafetyCategorySchema,
  label: Schema.String,
  details: Schema.String,
  status: patientSafetyStatusSchema,
  onsetDate: Schema.NullOr(localDateSchema),
  course: Schema.optionalKey(careCourseSchema),
  resolvedAt: Schema.NullOr(isoDateTimeSchema),
  exitedSafetyCategories: Schema.optionalKey(
    Schema.Struct({
      allergy: Schema.optionalKey(isoDateTimeSchema),
      medication: Schema.optionalKey(isoDateTimeSchema),
    }),
  ),
  createdByUserId: Schema.NullOr(Schema.String),
  updatedByUserId: Schema.NullOr(Schema.String),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createPatientSafetyEntryInputSchema = Schema.Struct({
  requestId: Schema.optional(idSchema),
  patientId: idSchema,
  category: patientSafetyCategorySchema,
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  details: withFieldDefault(Schema.String.check(Schema.isMaxLength(2000)), () => ""),
  status: withFieldDefault(patientSafetyStatusSchema, () => "active" as const),
  onsetDate: Schema.optional(Schema.NullOr(localDateSchema)),
  course: Schema.optionalKey(careCourseInputSchema),
  changeReason: Schema.optionalKey(
    Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(1000)),
  ),
}).mapFields(Struct.map(Schema.mutableKey));

const safetyPatchFields = {
  category: Schema.optional(patientSafetyCategorySchema),
  label: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
  details: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  status: Schema.optional(patientSafetyStatusSchema),
  statusChangeReason: Schema.optional(
    Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(1000)),
  ),
  onsetDate: Schema.optional(Schema.NullOr(localDateSchema)),
  course: Schema.optionalKey(careCourseInputSchema),
  changeReason: Schema.optionalKey(
    Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(1000)),
  ),
  expectedSourceHead: Schema.optionalKey(documentHeadSchema),
};
const safetyUpdate = Schema.Struct({
  requestId: idSchema,
  expectedUpdatedAt: isoDateTimeSchema,
  ...safetyPatchFields,
}).mapFields(Struct.map(Schema.mutableKey));
export const updatePatientSafetyEntryInputSchema = safetyUpdate.check(
  Schema.makeFilter(
    (value) =>
      [
        value.category,
        value.label,
        value.details,
        value.status,
        value.onsetDate,
        value.course,
      ].some((field) => field !== undefined),
    {
      message: "Informe ao menos uma alteração",
    },
  ),
);

const reviewCategory = Schema.Literals(["allergy", "medication"]);
export type ReviewCategory = typeof reviewCategory.Type;
const reviewRevision = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
export const reviewPatientSafetyInputSchema = Schema.Struct({
  requestId: idSchema,
  category: reviewCategory,
  expectedRevision: reviewRevision,
  disposition: Schema.Literals(["none_known", "active_list"]),
});
export type ReviewPatientSafetyInput = typeof reviewPatientSafetyInputSchema.Type;
export const recordedReviewSchema = Schema.Struct({
  revision: reviewRevision,
  disposition: reviewPatientSafetyInputSchema.fields.disposition,
  reviewedAt: isoDateTimeSchema,
  reviewedBy: Schema.NonEmptyString,
});
const safetyReviewState = Schema.Struct({
  category: reviewCategory,
  revision: reviewRevision,
  narrative: Schema.String,
  hasActive: Schema.Boolean,
  state: Schema.Literals([
    "unknown",
    "structured_unreviewed",
    "needs_review",
    "none_known",
    "active_list",
  ]),
  lastReview: Schema.NullOr(recordedReviewSchema),
  conflicted: Schema.optionalKey(Schema.Boolean),
});
export type SafetyReviewState = typeof safetyReviewState.Type;
export const patientSafetyEntryViewSchema = patientSafetyEntrySchema.pipe(
  Schema.fieldsAssign({
    sourceHead: Schema.optionalKey(documentHeadSchema),
    conflicted: Schema.optionalKey(Schema.Boolean),
  }),
);
export type PatientSafetyEntryView = typeof patientSafetyEntryViewSchema.Type;
export const patientSafetyListOutputSchema = Schema.Struct({
  reviews: Schema.Array(safetyReviewState),
  entries: Schema.Array(patientSafetyEntryViewSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientSafetyEntryOutputSchema = Schema.Struct({
  entry: patientSafetyEntryViewSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export type PatientSafetyCategory = Schema.Schema.Type<typeof patientSafetyCategorySchema>;
export type PatientSafetyStatus = Schema.Schema.Type<typeof patientSafetyStatusSchema>;
export type PatientSafetyEntry = Schema.Schema.Type<typeof patientSafetyEntrySchema>;
export type CreatePatientSafetyEntryInput = Schema.Schema.Type<
  typeof createPatientSafetyEntryInputSchema
>;
export type UpdatePatientSafetyEntryInput = Schema.Schema.Type<
  typeof updatePatientSafetyEntryInputSchema
>;
