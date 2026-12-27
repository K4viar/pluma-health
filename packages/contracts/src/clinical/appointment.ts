import { hasUpdateFields } from "../schema";
import { withFieldDefault } from "../schema";
import { CoercedNumber } from "../primitives/validators";
import { Struct, Schema } from "effect";
import { idSchema, isoDateTimeSchema, calendarDateSchema, paginationQuerySchema } from "../shared";

const appointmentStatusSchema = Schema.Literals([
  "scheduled",
  "in_progress",
  "completed",
  "cancelled",
  "no_show",
]);

// The token covers the entire current conflict set and effective booking.
export const appointmentConflictReviewSchema = Schema.Struct({
  reviewKey: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  reason: Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(1000)),
});
export type AppointmentConflictReview = typeof appointmentConflictReviewSchema.Type;

export const appointmentSchema = Schema.Struct({
  id: idSchema,
  patientId: Schema.NullOr(idSchema),
  patientName: Schema.String,
  startsAt: isoDateTimeSchema,
  durationMinutes: Schema.Finite.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(5),
    Schema.isLessThanOrEqualTo(480),
  ),
  reason: Schema.String,
  status: appointmentStatusSchema,
  statusReason: Schema.String,
  notes: Schema.String,
  clinicianUserId: Schema.optional(Schema.NullOr(Schema.Trim.check(Schema.isMinLength(1)))),
  serviceId: Schema.optional(Schema.NullOr(idSchema)),
  locationId: Schema.optional(Schema.NullOr(idSchema)),
  modality: Schema.optional(Schema.Literals(["in_person", "telemedicine"])),
  teamContext: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createAppointmentInputSchema = Schema.Struct({
  requestId: Schema.optional(idSchema),
  conflictReview: Schema.optional(appointmentConflictReviewSchema),
  patientId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  patientName: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  startsAt: isoDateTimeSchema,
  durationMinutes: withFieldDefault(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(5),
      Schema.isLessThanOrEqualTo(480),
    ),
    () => 30,
  ),
  reason: withFieldDefault(Schema.String.check(Schema.isMaxLength(300)), () => ""),
  notes: withFieldDefault(Schema.String.check(Schema.isMaxLength(2000)), () => ""),
  clinicianUserId: Schema.optional(Schema.NullOr(Schema.Trim.check(Schema.isMinLength(1)))),
  serviceId: Schema.optional(Schema.NullOr(idSchema)),
  locationId: Schema.optional(Schema.NullOr(idSchema)),
  modality: Schema.optional(Schema.Literals(["in_person", "telemedicine"])),
  teamContext: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
}).mapFields(Struct.map(Schema.mutableKey));

const appointmentUpdate = Schema.Struct({
  requestId: Schema.optional(idSchema),
  conflictReview: Schema.optional(appointmentConflictReviewSchema),
  patientId: Schema.optional(Schema.NullOr(idSchema)),
  patientName: Schema.optional(Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200))),
  startsAt: Schema.optional(isoDateTimeSchema),
  durationMinutes: Schema.optional(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(5),
      Schema.isLessThanOrEqualTo(480),
    ),
  ),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
  notes: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  clinicianUserId: Schema.optional(Schema.NullOr(Schema.Trim.check(Schema.isMinLength(1)))),
  serviceId: Schema.optional(Schema.NullOr(idSchema)),
  locationId: Schema.optional(Schema.NullOr(idSchema)),
  modality: Schema.optional(Schema.Literals(["in_person", "telemedicine"])),
  teamContext: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  status: Schema.optional(appointmentStatusSchema),
  statusReason: Schema.optional(Schema.Trim.check(Schema.isMaxLength(500))),
}).mapFields(Struct.map(Schema.mutableKey));
export const updateAppointmentInputSchema = appointmentUpdate.check(
  Schema.makeFilter((value) => {
    const issues: Schema.FilterIssue[] = [];
    const { requestId: _, conflictReview: __, ...fields } = value;
    if (!hasUpdateFields(appointmentUpdate.fields, fields)) {
      issues.push({ path: [], issue: "Informe ao menos um campo para atualizar" });
    }
    if (
      (value.status === "cancelled" || value.status === "no_show") &&
      (!value.statusReason || value.statusReason.length < 3)
    ) {
      issues.push({
        path: ["statusReason"],
        issue: "Informe o motivo do cancelamento ou da falta",
      });
    }
    return issues;
  }),
);

const appointmentWindowFields = {
  startsFrom: Schema.optional(isoDateTimeSchema),
  startsBefore: Schema.optional(isoDateTimeSchema),
};

function orderedAppointmentWindow({
  startsFrom,
  startsBefore,
}: {
  startsFrom?: string | undefined;
  startsBefore?: string | undefined;
}) {
  return !startsFrom || !startsBefore || Date.parse(startsFrom) < Date.parse(startsBefore);
}

export const appointmentWindowSchema = Schema.Struct(appointmentWindowFields).check(
  Schema.makeFilter(
    (value) =>
      Boolean(value.startsFrom) === Boolean(value.startsBefore) && orderedAppointmentWindow(value),
    { message: "Informe os limites de início e fim em ordem." },
  ),
);

export type AppointmentWindow = typeof appointmentWindowSchema.Type;

// Six calendar weeks plus the extra hour of a daylight-saving transition.
const maxCalendarWindowMs = (42 * 24 + 1) * 60 * 60 * 1000;
export const maxCalendarPageSize = 500;

export const appointmentListQuerySchema = paginationQuerySchema
  .pipe(
    Schema.fieldsAssign(
      Schema.Struct({
        ...appointmentWindowFields,
        windowLimit: Schema.optional(
          CoercedNumber.check(
            Schema.isInt(),
            Schema.isBetween({ minimum: 1, maximum: maxCalendarPageSize }),
          ),
        ),
        clinicianUserId: Schema.optional(Schema.NonEmptyString),
        patientId: Schema.optional(idSchema),
        date: Schema.optional(calendarDateSchema),
        from: Schema.optional(calendarDateSchema),
        to: Schema.optional(calendarDateSchema),
        status: Schema.optional(appointmentStatusSchema),
      }).mapFields(Struct.map(Schema.mutableKey)).fields,
    ),
  )
  .check(
    Schema.makeFilter(
      (value) =>
        !((value.startsFrom || value.startsBefore) && (value.date || value.from || value.to)) &&
        !(value.date && (value.from || value.to)) &&
        !(value.from && value.to && value.from > value.to) &&
        orderedAppointmentWindow(value) &&
        (value.windowLimit === undefined ||
          Boolean(
            value.startsFrom &&
            value.startsBefore &&
            Date.parse(value.startsBefore) - Date.parse(value.startsFrom) <= maxCalendarWindowMs,
          )),
      {
        message:
          "Informe um intervalo válido; a página ampliada exige uma janela de calendário de até seis semanas.",
      },
    ),
  );

export const appointmentListOutputSchema = Schema.Struct({
  appointments: Schema.Array(appointmentSchema).pipe(Schema.mutable),
  total: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
}).mapFields(Struct.map(Schema.mutableKey));

export const appointmentOutputSchema = Schema.Struct({
  appointment: appointmentSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export type Appointment = Schema.Schema.Type<typeof appointmentSchema>;
export type AppointmentStatus = Schema.Schema.Type<typeof appointmentStatusSchema>;
export type CreateAppointmentInput = Schema.Schema.Type<typeof createAppointmentInputSchema>;
export type UpdateAppointmentInput = Schema.Schema.Type<typeof updateAppointmentInputSchema>;
