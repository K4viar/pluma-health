import { Schema, Struct } from "effect";
import { withFieldDefault } from "../schema";
import { idSchema, isoDateTimeSchema, localDateSchema } from "../shared";

export const serviceModalitySchema = Schema.Literals(["in_person", "telemedicine", "both"]);

export const weekdaySchema = Schema.Literals(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);

export const timeOfDaySchema = Schema.String.check(
  Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
);

export const clinicLocationSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  address: Schema.String.check(Schema.isMaxLength(300)),
  modality: serviceModalitySchema,
  active: Schema.Boolean,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createClinicLocationInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  address: withFieldDefault(Schema.String.check(Schema.isMaxLength(300)), () => ""),
  modality: withFieldDefault(serviceModalitySchema, () => "in_person" as const),
}).mapFields(Struct.map(Schema.mutableKey));

export const clinicServiceSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  category: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  durationMinutes: Schema.Finite.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(5),
    Schema.isLessThanOrEqualTo(480),
  ),
  modality: serviceModalitySchema,
  preparationInstructions: Schema.String.check(Schema.isMaxLength(2000)),
  clinicianUserIds: Schema.Array(Schema.String).pipe(Schema.mutable),
  active: Schema.Boolean,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createClinicServiceInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  category: withFieldDefault(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
    () => "Consulta",
  ),
  durationMinutes: withFieldDefault(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(5),
      Schema.isLessThanOrEqualTo(480),
    ),
    () => 30,
  ),
  modality: withFieldDefault(serviceModalitySchema, () => "both" as const),
  preparationInstructions: withFieldDefault(
    Schema.String.check(Schema.isMaxLength(2000)),
    () => "",
  ),
  clinicianUserIds: withFieldDefault(Schema.Array(Schema.String).pipe(Schema.mutable), () => []),
}).mapFields(Struct.map(Schema.mutableKey));

export const updateClinicServiceInputSchema = Schema.Struct({
  name: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160))),
  category: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
  durationMinutes: Schema.optional(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(5),
      Schema.isLessThanOrEqualTo(480),
    ),
  ),
  modality: Schema.optional(serviceModalitySchema),
  preparationInstructions: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  clinicianUserIds: Schema.optional(Schema.Array(Schema.String).pipe(Schema.mutable)),
  active: Schema.optional(Schema.Boolean),
}).mapFields(Struct.map(Schema.mutableKey));

export const availabilityRangeSchema = Schema.Struct({
  id: idSchema,
  weekdays: Schema.Array(weekdaySchema).pipe(Schema.mutable),
  startTime: timeOfDaySchema,
  endTime: timeOfDaySchema,
  locationIds: Schema.Array(idSchema).pipe(Schema.mutable),
  serviceIds: Schema.Array(idSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export const scheduleAvailabilitySchema = Schema.Struct({
  id: idSchema,
  clinicianUserId: Schema.String.check(Schema.isMinLength(1)),
  maxBookingDaysAhead: Schema.Finite.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(365),
  ),
  ranges: Schema.Array(availabilityRangeSchema).pipe(Schema.mutable),
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const upsertScheduleAvailabilityInputSchema = Schema.Struct({
  clinicianUserId: Schema.String.check(Schema.isMinLength(1)),
  maxBookingDaysAhead: withFieldDefault(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(365),
    ),
    () => 60,
  ),
  ranges: Schema.Array(availabilityRangeSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export const scheduleBlockKindSchema = Schema.Literals(["full_period", "daily_window"]);

export const scheduleBlockSchema = Schema.Struct({
  id: idSchema,
  clinicianUserId: Schema.NullOr(Schema.String),
  locationId: Schema.NullOr(idSchema),
  kind: scheduleBlockKindSchema,
  external: Schema.optionalKey(
    Schema.Struct({
      source: Schema.Literal("google_calendar"),
      startsAt: isoDateTimeSchema,
      endsAt: isoDateTimeSchema,
    }),
  ),
  startDate: localDateSchema,
  endDate: localDateSchema,
  startTime: Schema.NullOr(timeOfDaySchema),
  endTime: Schema.NullOr(timeOfDaySchema),
  weekdays: Schema.Array(weekdaySchema).pipe(Schema.mutable),
  reason: Schema.String.check(Schema.isMaxLength(300)),
  showReasonToPatient: Schema.Boolean,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createScheduleBlockInputSchema = Schema.Struct({
  clinicianUserId: withFieldDefault(Schema.NullOr(Schema.String), () => null),
  locationId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  kind: scheduleBlockKindSchema,
  startDate: localDateSchema,
  endDate: localDateSchema,
  startTime: withFieldDefault(Schema.NullOr(timeOfDaySchema), () => null),
  endTime: withFieldDefault(Schema.NullOr(timeOfDaySchema), () => null),
  weekdays: withFieldDefault(Schema.Array(weekdaySchema).pipe(Schema.mutable), () => []),
  reason: withFieldDefault(Schema.String.check(Schema.isMaxLength(300)), () => "Horário bloqueado"),
  showReasonToPatient: withFieldDefault(Schema.Boolean, () => false),
}).mapFields(Struct.map(Schema.mutableKey));

export const holidayOverrideSchema = Schema.Struct({
  date: localDateSchema,
  name: Schema.String,
  blocked: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));

export const holidayPreferenceSchema = Schema.Struct({
  id: idSchema,
  blockNationalHolidaysByDefault: Schema.Boolean,
  overrides: Schema.Array(holidayOverrideSchema).pipe(Schema.mutable),
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const updateHolidayPreferenceInputSchema = Schema.Struct({
  blockNationalHolidaysByDefault: Schema.Boolean,
  overrides: withFieldDefault(Schema.Array(holidayOverrideSchema).pipe(Schema.mutable), () => []),
}).mapFields(Struct.map(Schema.mutableKey));

export const waitlistStatusSchema = Schema.Literals(["waiting", "offered", "booked", "cancelled"]);

export const waitlistEntrySchema = Schema.Struct({
  id: idSchema,
  patientId: idSchema,
  patientName: Schema.String,
  clinicianUserId: Schema.NullOr(Schema.String),
  serviceId: Schema.NullOr(idSchema),
  preferredPeriod: Schema.String.check(Schema.isMaxLength(160)),
  notes: Schema.String.check(Schema.isMaxLength(1000)),
  status: waitlistStatusSchema,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createWaitlistEntryInputSchema = Schema.Struct({
  patientId: idSchema,
  patientName: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  clinicianUserId: withFieldDefault(Schema.NullOr(Schema.String), () => null),
  serviceId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  preferredPeriod: withFieldDefault(
    Schema.String.check(Schema.isMaxLength(160)),
    () => "Qualquer horário",
  ),
  notes: withFieldDefault(Schema.String.check(Schema.isMaxLength(1000)), () => ""),
}).mapFields(Struct.map(Schema.mutableKey));

export const availableSlotSchema = Schema.Struct({
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
  clinicianUserId: Schema.String,
  locationId: Schema.NullOr(idSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const scheduleConflictSchema = Schema.Struct({
  kind: Schema.Literals([
    "appointment_overlap",
    "schedule_block",
    "google_calendar",
    "holiday",
    "outside_availability",
  ]),
  message: Schema.String,
  conflictingId: Schema.NullOr(Schema.String),
  // The preview API adds the same token to each member of the current set.
  reviewKey: Schema.optional(Schema.String),
}).mapFields(Struct.map(Schema.mutableKey));

export type ServiceModality = Schema.Schema.Type<typeof serviceModalitySchema>;
export type Weekday = Schema.Schema.Type<typeof weekdaySchema>;
export type ClinicLocation = Schema.Schema.Type<typeof clinicLocationSchema>;
export type ClinicService = Schema.Schema.Type<typeof clinicServiceSchema>;
export type CreateClinicServiceInput = Schema.Schema.Type<typeof createClinicServiceInputSchema>;
export type UpdateClinicServiceInput = Schema.Schema.Type<typeof updateClinicServiceInputSchema>;
export type AvailabilityRange = Schema.Schema.Type<typeof availabilityRangeSchema>;
export type ScheduleAvailability = Schema.Schema.Type<typeof scheduleAvailabilitySchema>;
export type ScheduleBlock = Schema.Schema.Type<typeof scheduleBlockSchema>;
export type CreateScheduleBlockInput = Schema.Schema.Type<typeof createScheduleBlockInputSchema>;
export type HolidayPreference = Schema.Schema.Type<typeof holidayPreferenceSchema>;
export type WaitlistEntry = Schema.Schema.Type<typeof waitlistEntrySchema>;
export type AvailableSlot = Schema.Schema.Type<typeof availableSlotSchema>;
export type ScheduleConflict = Schema.Schema.Type<typeof scheduleConflictSchema>;
