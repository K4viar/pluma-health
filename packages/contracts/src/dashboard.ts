import { Struct, Schema } from "effect";
import { appointmentSchema, appointmentWindowSchema } from "./clinical/appointment";
import { patientSchema } from "./clinical/patient";

// Only add the view selector; the original date fields and their paired,
// ordered-window check remain unchanged.
export const dashboardQuerySchema = appointmentWindowSchema.mapFields(
  (fields) => ({ ...fields, view: Schema.optional(Schema.Literal("queue")) }),
  { unsafePreserveChecks: true },
);
const nonNegativeInt = Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

export const dashboardWorklistSchema = Schema.Struct({
  openEncounters: nonNegativeInt,
  undeliveredDocuments: nonNegativeInt,
  pendingExams: nonNegativeInt,
  pendingReturns: nonNegativeInt,
}).mapFields(Struct.map(Schema.mutableKey));
export type DashboardWorklist = Schema.Schema.Type<typeof dashboardWorklistSchema>;

export const dashboardQueueOutputSchema = Schema.Struct({
  todayAppointments: Schema.Array(appointmentSchema).pipe(Schema.mutable),
  worklist: Schema.optionalKey(dashboardWorklistSchema),
}).mapFields(Struct.map(Schema.mutableKey));

const dashboardStatsSchema = Schema.Struct({
  totalPatients: nonNegativeInt,
  totalConsultations: nonNegativeInt,
  totalPrescriptions: nonNegativeInt,
  totalExamRequests: nonNegativeInt,
  totalMedicalCertificates: nonNegativeInt,
  todayAppointments: nonNegativeInt,
}).mapFields(Struct.map(Schema.mutableKey));

export const dashboardOutputSchema = Schema.Struct({
  ...dashboardQueueOutputSchema.fields,
  stats: dashboardStatsSchema,
  recentPatients: Schema.Array(patientSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));
