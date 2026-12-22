import { Struct, Schema } from "effect";
import { appointmentSchema, appointmentWindowSchema } from "./clinical/appointment";
import { patientSchema } from "./clinical/patient";

// Only add the view selector; the original date fields and their paired,
// ordered-window check remain unchanged.
export const dashboardQuerySchema = appointmentWindowSchema.mapFields(
  (fields) => ({ ...fields, view: Schema.optional(Schema.Literal("queue")) }),
  { unsafePreserveChecks: true },
);
export const dashboardQueueOutputSchema = Schema.Struct({
  todayAppointments: Schema.Array(appointmentSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

const dashboardStatsSchema = Schema.Struct({
  totalPatients: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  totalConsultations: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  totalPrescriptions: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  totalExamRequests: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  totalMedicalCertificates: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  todayAppointments: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
}).mapFields(Struct.map(Schema.mutableKey));

export const dashboardOutputSchema = Schema.Struct({
  ...dashboardQueueOutputSchema.fields,
  stats: dashboardStatsSchema,
  recentPatients: Schema.Array(patientSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));
