import { Schema, Struct } from "effect";
import { hasUpdateFields, withFieldDefault } from "../schema";
import { calendarDateSchema, idSchema, isoDateTimeSchema } from "../shared";
import {
  appointmentConflictReviewSchema,
  appointmentSchema,
  type AppointmentStatus,
} from "./appointment";
import { documentHeadSchema } from "./document-identity";

const nonEmptyActor = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(200));
const returnReasonSchema = Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(500));
const returnNotesSchema = Schema.String.check(Schema.isMaxLength(1000));
const returnWindowDaysSchema = Schema.Finite.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(730),
);

export const returnRequestStatusSchema = Schema.Literals([
  "requested",
  "scheduled",
  "completed",
  "cancelled",
]);
export type ReturnRequestStatus = Schema.Schema.Type<typeof returnRequestStatusSchema>;

export const returnAppointmentLinkStateSchema = Schema.Literals([
  "none",
  "scheduled",
  "in_progress",
  "completed",
  "cancelled",
  "no_show",
  "trashed",
  "missing",
]);
export type ReturnAppointmentLinkState = Schema.Schema.Type<
  typeof returnAppointmentLinkStateSchema
>;

export const returnRequestSchema = Schema.Struct({
  id: idSchema,
  patientId: idSchema,
  consultationId: Schema.NullOr(idSchema),
  consultationSourceHead: Schema.NullOr(documentHeadSchema),
  status: returnRequestStatusSchema,
  reason: returnReasonSchema,
  notes: returnNotesSchema,
  targetDate: Schema.NullOr(calendarDateSchema),
  windowDays: Schema.NullOr(returnWindowDaysSchema),
  clinicianUserId: Schema.NullOr(nonEmptyActor),
  appointmentId: Schema.NullOr(idSchema),
  createdByUserId: nonEmptyActor,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  cancelledAt: Schema.NullOr(isoDateTimeSchema),
  cancelledByUserId: Schema.NullOr(nonEmptyActor),
  cancellationReason: Schema.NullOr(returnReasonSchema),
})
  .check(
    Schema.makeFilter(
      (value) =>
        (value.consultationId !== null || value.consultationSourceHead === null) &&
        (value.status === "scheduled" ? value.appointmentId !== null : true) &&
        (value.status === "cancelled"
          ? value.cancelledAt !== null &&
            value.cancelledByUserId !== null &&
            value.cancellationReason !== null
          : value.cancelledAt === null &&
            value.cancelledByUserId === null &&
            value.cancellationReason === null),
      { message: "Estado ou vínculo da solicitação de retorno inconsistente." },
    ),
  )
  .mapFields(Struct.map(Schema.mutableKey));
export type ReturnRequest = Schema.Schema.Type<typeof returnRequestSchema>;

export const returnRequestAppointmentSummarySchema = Schema.Struct({
  id: idSchema,
  startsAt: isoDateTimeSchema,
  durationMinutes: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(5)),
  status: appointmentSchema.fields.status,
  clinicianUserId: Schema.NullOr(Schema.String),
}).mapFields(Struct.map(Schema.mutableKey));
export type ReturnRequestAppointmentSummary = {
  id: string;
  startsAt: string;
  durationMinutes: number;
  status: AppointmentStatus;
  clinicianUserId: string | null;
};

export const returnRequestViewSchema = Schema.Struct({
  ...returnRequestSchema.fields,
  patientName: Schema.String,
  patientDateOfBirth: Schema.String,
  patientCpfMasked: Schema.String,
  effectiveStatus: returnRequestStatusSchema,
  appointmentLinkState: returnAppointmentLinkStateSchema,
  appointment: Schema.NullOr(returnRequestAppointmentSummarySchema),
}).mapFields(Struct.map(Schema.mutableKey));
export type ReturnRequestView = Schema.Schema.Type<typeof returnRequestViewSchema>;

export const createReturnRequestInputSchema = Schema.Struct({
  requestId: Schema.optional(idSchema),
  patientId: idSchema,
  consultationId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  reason: returnReasonSchema,
  notes: withFieldDefault(returnNotesSchema, () => ""),
  targetDate: withFieldDefault(Schema.NullOr(calendarDateSchema), () => null),
  windowDays: withFieldDefault(Schema.NullOr(returnWindowDaysSchema), () => null),
  clinicianUserId: Schema.optional(Schema.NullOr(nonEmptyActor)),
}).mapFields(Struct.map(Schema.mutableKey));
export type CreateReturnRequestInput = Schema.Schema.Type<typeof createReturnRequestInputSchema>;

const updateReturnRequestBase = Schema.Struct({
  requestId: Schema.optional(idSchema),
  expectedUpdatedAt: isoDateTimeSchema,
  reason: Schema.optional(returnReasonSchema),
  notes: Schema.optional(returnNotesSchema),
  targetDate: Schema.optional(Schema.NullOr(calendarDateSchema)),
  windowDays: Schema.optional(Schema.NullOr(returnWindowDaysSchema)),
  clinicianUserId: Schema.optional(Schema.NullOr(nonEmptyActor)),
}).mapFields(Struct.map(Schema.mutableKey));

export const updateReturnRequestInputSchema = updateReturnRequestBase.check(
  Schema.makeFilter((value) => {
    const { requestId: _, expectedUpdatedAt: __, ...fields } = value;
    if (!hasUpdateFields(updateReturnRequestBase.fields, fields)) {
      return { path: [], issue: "Informe ao menos um campo para revisar o retorno." };
    }
    return undefined;
  }),
);
export type UpdateReturnRequestInput = Schema.Schema.Type<typeof updateReturnRequestInputSchema>;

export const scheduleReturnRequestInputSchema = Schema.Struct({
  requestId: Schema.optional(idSchema),
  expectedUpdatedAt: isoDateTimeSchema,
  startsAt: isoDateTimeSchema,
  durationMinutes: withFieldDefault(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(5),
      Schema.isLessThanOrEqualTo(480),
    ),
    () => 30,
  ),
  clinicianUserId: Schema.optional(Schema.NullOr(nonEmptyActor)),
  serviceId: Schema.optional(Schema.NullOr(idSchema)),
  locationId: Schema.optional(Schema.NullOr(idSchema)),
  modality: Schema.optional(Schema.Literals(["in_person", "telemedicine"])),
  teamContext: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  notes: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  conflictReview: Schema.optional(appointmentConflictReviewSchema),
}).mapFields(Struct.map(Schema.mutableKey));
export type ScheduleReturnRequestInput = Schema.Schema.Type<
  typeof scheduleReturnRequestInputSchema
>;

export const cancelReturnRequestInputSchema = Schema.Struct({
  requestId: Schema.optional(idSchema),
  expectedUpdatedAt: isoDateTimeSchema,
  reason: returnReasonSchema,
}).mapFields(Struct.map(Schema.mutableKey));
export type CancelReturnRequestInput = Schema.Schema.Type<typeof cancelReturnRequestInputSchema>;

export const returnRequestListQuerySchema = Schema.Struct({
  patientId: Schema.optional(idSchema),
  consultationId: Schema.optional(idSchema),
  status: Schema.optional(returnRequestStatusSchema),
}).mapFields(Struct.map(Schema.mutableKey));
export type ReturnRequestListQuery = Schema.Schema.Type<typeof returnRequestListQuerySchema>;

export const returnRequestOutputSchema = Schema.Struct({
  returnRequest: returnRequestViewSchema,
}).mapFields(Struct.map(Schema.mutableKey));
export type ReturnRequestOutput = Schema.Schema.Type<typeof returnRequestOutputSchema>;

export const scheduleReturnRequestOutputSchema = Schema.Struct({
  returnRequest: returnRequestViewSchema,
  appointment: appointmentSchema,
}).mapFields(Struct.map(Schema.mutableKey));
export type ScheduleReturnRequestOutput = Schema.Schema.Type<
  typeof scheduleReturnRequestOutputSchema
>;

export const returnRequestListOutputSchema = Schema.Struct({
  returnRequests: Schema.Array(returnRequestViewSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));
export type ReturnRequestListOutput = Schema.Schema.Type<typeof returnRequestListOutputSchema>;
