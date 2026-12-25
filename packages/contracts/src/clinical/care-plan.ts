import { Schema, Struct } from "effect";
import { calendarDateSchema, idSchema, isoDateTimeSchema, localDateSchema } from "../shared";
import { documentHeadSchema } from "./document-identity";

const text = (max: number) => Schema.Trim.check(Schema.isMaxLength(max));
export const careSourceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("manual"),
    basis: Schema.Literals([
      "clinician_observation",
      "patient_report",
      "reviewed_history",
      "not_specified",
    ]),
  }),
  Schema.Struct({
    kind: Schema.Literal("encounter"),
    consultationId: idSchema,
    sourceHead: documentHeadSchema,
  }),
]);
export type CareSource = typeof careSourceSchema.Type;
export const careCourseInputSchema = Schema.Struct({
  source: careSourceSchema,
  purpose: text(500),
  plan: text(2000),
  effectiveStartDate: Schema.NullOr(calendarDateSchema),
  effectiveEndDate: Schema.NullOr(calendarDateSchema),
});
export const careCourseSchema = careCourseInputSchema.pipe(
  Schema.fieldsAssign({
    confirmedBy: Schema.NonEmptyString,
    confirmedAt: isoDateTimeSchema,
    reason: text(1000),
  }),
);
export type CareCourseInput = typeof careCourseInputSchema.Type;
export type CareCourse = typeof careCourseSchema.Type;

const goalFields = {
  id: idSchema,
  title: text(200).check(Schema.isMinLength(1)),
  status: Schema.Literals(["active", "achieved", "paused", "cancelled"]),
  targetDate: Schema.NullOr(localDateSchema),
  notes: text(500),
};
export const patientCareGoalSchema = Schema.Struct({
  ...goalFields,
  // Preserve historical snapshot bytes, including spaces. Normalize only new commands.
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  notes: Schema.String.check(Schema.isMaxLength(500)),
  course: Schema.optionalKey(careCourseSchema),
}).mapFields(Struct.map(Schema.mutableKey));
const interventionFields = {
  id: idSchema,
  title: text(200).check(Schema.isMinLength(1)),
  status: Schema.Literals(["planned", "in_progress", "completed", "paused", "cancelled"]),
  goalId: Schema.NullOr(idSchema),
  problemId: Schema.NullOr(idSchema),
  targetDate: Schema.NullOr(calendarDateSchema),
  notes: text(500),
};
export const patientCareInterventionSchema = Schema.Struct({
  ...interventionFields,
  course: careCourseSchema,
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientCareGoal = typeof patientCareGoalSchema.Type;
export type PatientCareIntervention = typeof patientCareInterventionSchema.Type;
const changeFields = {
  operation: Schema.Literals(["create", "update"]),
  reason: text(1000).check(Schema.isMinLength(5)),
};
export const carePlanChangeSchema = Schema.Union([
  Schema.Struct({
    ...changeFields,
    kind: Schema.Literal("goal"),
    item: Schema.Struct({
      ...goalFields,
      targetDate: Schema.NullOr(calendarDateSchema),
      course: careCourseInputSchema,
    }),
  }),
  Schema.Struct({
    ...changeFields,
    kind: Schema.Literal("intervention"),
    item: Schema.Struct({ ...interventionFields, course: careCourseInputSchema }),
  }),
]);
export const carePlanCommandSchema = Schema.Struct({
  requestId: idSchema,
  expectedProfileUpdatedAt: isoDateTimeSchema,
  expectedProfileHead: Schema.NullOr(documentHeadSchema),
  confirmed: Schema.Literal(true),
  changes: Schema.Array(carePlanChangeSchema).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export type CarePlanCommand = typeof carePlanCommandSchema.Type;
export type CarePlanChange = typeof carePlanChangeSchema.Type;
export const carePlanViewSchema = Schema.Struct({
  patientId: idSchema,
  profileUpdatedAt: isoDateTimeSchema,
  profileHead: Schema.NullOr(documentHeadSchema),
  conflicted: Schema.Boolean,
  goals: Schema.Array(patientCareGoalSchema),
  interventions: Schema.Array(patientCareInterventionSchema),
});
export type CarePlanView = typeof carePlanViewSchema.Type;
