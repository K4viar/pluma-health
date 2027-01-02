import type { Appointment, AppointmentConflictReview } from "@pluma/contracts/appointment";
import type { ScheduleCandidate } from "@pluma/clinical-domain/schedule-slots";
import { linkedCalendarOwners } from "../services/google-calendar/state";
import { Schema } from "effect";
import {
  clinicLocationSchema,
  createClinicLocationInputSchema,
  createClinicServiceInputSchema,
  createScheduleBlockInputSchema,
  createWaitlistEntryInputSchema,
  serviceModalitySchema,
  scheduleBlockSchema,
  updateClinicServiceInputSchema,
  updateHolidayPreferenceInputSchema,
  upsertScheduleAvailabilityInputSchema,
  waitlistStatusSchema,
} from "@pluma/contracts/clinical/schedule";
import type {
  CreateScheduleBlockInput,
  ScheduleBlock,
  Weekday,
  WaitlistEntry,
} from "@pluma/contracts/clinical/schedule";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { idSchema, isoDateTimeSchema, calendarDateSchema } from "@pluma/contracts/shared";
import {
  brazilianNationalHolidays,
  upcomingHolidays,
  computeAvailableSlots,
  detectScheduleConflicts,
  scheduleLocalDate,
} from "@pluma/clinical-domain/schedule-slots";
import { clinicTimeZone } from "@pluma/clinical-domain/clinic-calendar";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import { listLocalUsers } from "../auth/local-auth";
import type { ClinicalContext } from "./context";

const holidayPreferenceId = "00000000-0000-0000-0000-000000000000";
const timezone = Schema.optional(
  Schema.String.check(
    Schema.makeFilter((value) => {
      try {
        return Boolean(
          new Intl.DateTimeFormat("pt-BR", { timeZone: value }).resolvedOptions().timeZone,
        );
      } catch {
        return false;
      }
    }),
  ),
);
const clinicianId = Schema.NonEmptyString;
const availabilityQuery = Schema.Struct({ clinicianUserId: Schema.optional(clinicianId) });
const optionalResource = Schema.optional(Schema.NullOr(idSchema));
const duration = Schema.Finite.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 5, maximum: 480 }),
);
const days = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 366 }),
);
const updateLocation = Schema.Struct({
  name: Schema.optionalKey(clinicLocationSchema.fields.name),
  address: Schema.optionalKey(clinicLocationSchema.fields.address),
  modality: Schema.optionalKey(serviceModalitySchema),
  active: Schema.optionalKey(Schema.Boolean),
});
const updateWaitlist = Schema.Struct({
  clinicianUserId: Schema.optionalKey(Schema.NullOr(clinicianId)),
  serviceId: Schema.optionalKey(Schema.NullOr(idSchema)),
  preferredPeriod: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(160))),
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
  status: Schema.optionalKey(waitlistStatusSchema),
});
const updateBlock = Schema.Struct({
  clinicianUserId: Schema.optionalKey(scheduleBlockSchema.fields.clinicianUserId),
  locationId: Schema.optionalKey(scheduleBlockSchema.fields.locationId),
  kind: Schema.optionalKey(scheduleBlockSchema.fields.kind),
  startDate: Schema.optionalKey(scheduleBlockSchema.fields.startDate),
  endDate: Schema.optionalKey(scheduleBlockSchema.fields.endDate),
  startTime: Schema.optionalKey(scheduleBlockSchema.fields.startTime),
  endTime: Schema.optionalKey(scheduleBlockSchema.fields.endTime),
  weekdays: Schema.optionalKey(scheduleBlockSchema.fields.weekdays),
  reason: Schema.optionalKey(scheduleBlockSchema.fields.reason),
  showReasonToPatient: Schema.optionalKey(scheduleBlockSchema.fields.showReasonToPatient),
});
const blocksQuery = Schema.Struct({
  scope: Schema.optional(Schema.Literals(["active", "ended", "all"])),
  timeZone: timezone,
});
const slotsQuery = Schema.Struct({
  fromDate: calendarDateSchema,
  toDate: calendarDateSchema,
  clinicianUserId: clinicianId,
  serviceId: optionalResource,
  locationId: optionalResource,
  durationMinutes: Schema.optional(
    Schema.NumberFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 5, maximum: 480 })),
  ),
  timeZone: timezone,
});
const conflictsInput = Schema.Struct({
  startsAt: isoDateTimeSchema,
  durationMinutes: duration,
  clinicianUserId: Schema.optional(Schema.NullOr(clinicianId)),
  serviceId: optionalResource,
  locationId: optionalResource,
  appointmentId: Schema.optional(idSchema),
  status: Schema.optional(Schema.Literals(["scheduled", "in_progress", "completed"])),
  timeZone: timezone,
});
const holidayQuery = Schema.Struct({ fromDate: calendarDateSchema, days });

const waitlistTransitions: Record<WaitlistEntry["status"], readonly WaitlistEntry["status"][]> = {
  waiting: ["offered", "booked", "cancelled"],
  offered: ["waiting", "booked", "cancelled"],
  booked: ["waiting"],
  cancelled: ["waiting"],
};

const weekdays: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function isBlockEnded(block: ScheduleBlock, today: string, time: string) {
  if (block.endDate < today) return true;
  if (block.kind === "full_period") return false;
  const endDate = new Date(block.endDate);
  for (let offset = 0; offset < 7; offset++) {
    const date = endDate.toISOString().slice(0, 10);
    if (date < block.startDate) return true;
    const weekday = weekdays[endDate.getUTCDay()];
    if (weekday && block.weekdays.includes(weekday))
      return date < today || (date === today && block.endTime !== null && block.endTime <= time);
    endDate.setUTCDate(endDate.getUTCDate() - 1);
  }
  return true;
}

export class NativeScheduleConfig {
  constructor(private readonly context: ClinicalContext) {}

  professionals() {
    return listLocalUsers(this.context.vault)
      .filter(({ role }) => roleHasPermission(role, "clinical:write"))
      .map(({ id, name }) => ({ id, name }))
      .toSorted((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  requireProfessional(id: string) {
    if (!this.professionals().some((user) => user.id === id))
      throw new AppError("Profissional não encontrado.", 404);
  }

  private requireScheduleOwner(id: string | null) {
    const { actor } = this.context;
    if (
      !roleHasPermission(actor.role, "settings:manage") &&
      (id !== actor.id || !roleHasPermission(actor.role, "clinical:write"))
    )
      throw new AppError("Permissão insuficiente.", 403);
  }

  listLocations() {
    return this.context
      .list("clinicLocation")
      .map(({ entity }) => entity)
      .toSorted((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  createLocation(input: unknown) {
    const data = Schema.decodeUnknownSync(createClinicLocationInputSchema)(input);
    const id = newId();
    const now = this.context.now();
    return this.context.save(
      "clinicLocation",
      id,
      { ...data, id, active: true, createdAt: now, updatedAt: now },
      data,
      { reason: "Local de atendimento cadastrado", type: "ClinicLocationCreated.v1" },
    );
  }

  updateLocation(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateLocation)(input);
    const current = this.context.require("clinicLocation", id).entity;
    return this.context.save(
      "clinicLocation",
      id,
      { ...current, ...data, updatedAt: this.context.now(current.updatedAt) },
      data,
      { reason: "Local de atendimento atualizado", type: "ClinicLocationUpdated.v1" },
    );
  }

  removeLocation(id: string) {
    const current = this.context.require("clinicLocation", id).entity;
    this.context.save(
      "clinicLocation",
      id,
      { ...current, updatedAt: this.context.now(current.updatedAt) },
      id,
      {
        reason: "Local de atendimento removido",
        type: "ClinicLocationDeleted.v1",
        tombstone: true,
      },
    );
  }

  listServices() {
    return this.context
      .list("clinicService")
      .map(({ entity }) => entity)
      .toSorted((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }

  createService(input: unknown) {
    const data = Schema.decodeUnknownSync(createClinicServiceInputSchema)(input);
    for (const clinician of data.clinicianUserIds) this.requireProfessional(clinician);
    const id = newId();
    const now = this.context.now();
    return this.context.save(
      "clinicService",
      id,
      { ...data, id, active: true, createdAt: now, updatedAt: now },
      data,
      { reason: "Serviço cadastrado", type: "ClinicServiceCreated.v1" },
    );
  }

  updateService(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateClinicServiceInputSchema)(input);
    const current = this.context.require("clinicService", id).entity;
    for (const clinician of data.clinicianUserIds ?? []) this.requireProfessional(clinician);
    return this.context.save(
      "clinicService",
      id,
      {
        ...current,
        name: data.name ?? current.name,
        category: data.category ?? current.category,
        durationMinutes: data.durationMinutes ?? current.durationMinutes,
        modality: data.modality ?? current.modality,
        preparationInstructions: data.preparationInstructions ?? current.preparationInstructions,
        clinicianUserIds: data.clinicianUserIds ?? current.clinicianUserIds,
        active: data.active ?? current.active,
        updatedAt: this.context.now(current.updatedAt),
      },
      data,
      { reason: "Serviço atualizado", type: "ClinicServiceUpdated.v1" },
    );
  }

  removeService(id: string) {
    const current = this.context.require("clinicService", id).entity;
    this.context.save(
      "clinicService",
      id,
      { ...current, updatedAt: this.context.now(current.updatedAt) },
      id,
      { reason: "Serviço removido", type: "ClinicServiceDeleted.v1", tombstone: true },
    );
  }

  private availabilityFor(clinicianUserId: string) {
    return (
      this.context
        .list("scheduleAvailability")
        .find(({ entity }) => entity.clinicianUserId === clinicianUserId)?.entity ?? null
    );
  }

  listAvailability(input: unknown) {
    const query = Schema.decodeUnknownSync(availabilityQuery)(input);
    const { actor } = this.context;
    const target =
      query.clinicianUserId ?? (roleHasPermission(actor.role, "settings:manage") ? null : actor.id);
    this.requireScheduleOwner(target);
    if (target === null)
      return this.context.list("scheduleAvailability").map(({ entity }) => entity);
    const row = this.availabilityFor(target);
    return row ? [row] : [];
  }

  upsertAvailability(input: unknown) {
    const data = Schema.decodeUnknownSync(upsertScheduleAvailabilityInputSchema)(input);
    this.requireScheduleOwner(data.clinicianUserId);
    this.requireProfessional(data.clinicianUserId);
    if (new Set(data.ranges.map((range) => range.id)).size !== data.ranges.length)
      throw new AppError("As faixas de atendimento devem ser distintas.", 400);
    for (const range of data.ranges) {
      if (!range.weekdays.length || range.startTime >= range.endTime)
        throw new AppError("Informe os dias e os horários da faixa em ordem.", 400);
      for (const id of range.locationIds) this.context.require("clinicLocation", id);
      for (const id of range.serviceIds) this.context.require("clinicService", id);
    }
    const current = this.availabilityFor(data.clinicianUserId);
    const id = current?.id ?? newId();
    return this.context.save(
      "scheduleAvailability",
      id,
      { ...data, id, updatedAt: this.context.now(current?.updatedAt) },
      data,
      { reason: "Horários de atendimento atualizados", type: "ScheduleAvailabilityUpdated.v1" },
    );
  }

  private blocks() {
    const vault = this.context.vault;
    const canReadClinical = roleHasPermission(this.context.actor.role, "records:read");
    const blocks = this.context
      .list("scheduleBlock")
      .filter(
        ({ entity, revision }) =>
          !entity.external || vault.factDeviceId(revision.factId) === vault.deviceId,
      )
      .map(({ entity }) =>
        canReadClinical || entity.showReasonToPatient
          ? entity
          : { ...entity, reason: "Horário bloqueado" },
      );
    if (!blocks.some(({ external }) => external)) return blocks;
    const linked = linkedCalendarOwners(vault);
    return blocks.filter(
      (block) => !block.external || (block.clinicianUserId && linked.has(block.clinicianUserId)),
    );
  }

  listBlocks(input: unknown) {
    const query = Schema.decodeUnknownSync(blocksQuery)(input);
    const now = Date.now();
    const today = scheduleLocalDate(now, clinicTimeZone);
    const time = new Intl.DateTimeFormat("pt-BR", {
      timeZone: clinicTimeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(now);
    return this.blocks()
      .filter((block) => {
        if (query.scope === "all") return true;
        const ended = block.external
          ? Date.parse(block.external.endsAt) <= now
          : isBlockEnded(block, today, time);
        return query.scope === "ended" ? ended : !ended;
      })
      .toSorted((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
  }

  private blockData(input: unknown): CreateScheduleBlockInput {
    const data = Schema.decodeUnknownSync(createScheduleBlockInputSchema)(input);
    this.requireScheduleOwner(data.clinicianUserId);
    if (
      !Schema.is(calendarDateSchema)(data.startDate) ||
      !Schema.is(calendarDateSchema)(data.endDate) ||
      data.startDate > data.endDate
    )
      throw new AppError("Informe as datas do bloqueio em ordem.", 400);
    if (data.locationId) this.context.require("clinicLocation", data.locationId);
    if (data.clinicianUserId) this.requireProfessional(data.clinicianUserId);
    if (data.kind === "full_period")
      return { ...data, startTime: null, endTime: null, weekdays: [] };
    if (!data.weekdays.length || !data.startTime || !data.endTime || data.startTime >= data.endTime)
      throw new AppError("Selecione os dias e informe os horários do bloqueio em ordem.", 400);
    return data;
  }

  createBlock(input: unknown) {
    const data = this.blockData(input);
    const id = newId();
    const now = this.context.now();
    return this.context.save(
      "scheduleBlock",
      id,
      { ...data, id, createdAt: now, updatedAt: now },
      data,
      { reason: "Bloqueio de agenda registrado", type: "ScheduleBlockCreated.v1" },
    );
  }

  updateBlock(id: string, input: unknown) {
    const current = this.context.require("scheduleBlock", id).entity;
    if (current.external)
      throw new AppError("Este bloqueio do Google Agenda é somente para leitura.", 409);
    this.requireScheduleOwner(current.clinicianUserId);
    const patch = Schema.decodeUnknownSync(updateBlock)(input);
    const data = this.blockData({ ...current, ...patch });
    return this.context.save(
      "scheduleBlock",
      id,
      { ...current, ...data, updatedAt: this.context.now(current.updatedAt) },
      data,
      { reason: "Bloqueio de agenda atualizado", type: "ScheduleBlockUpdated.v1" },
    );
  }

  removeBlock(id: string) {
    const current = this.context.require("scheduleBlock", id).entity;
    if (current.external)
      throw new AppError("Este bloqueio do Google Agenda é somente para leitura.", 409);
    this.requireScheduleOwner(current.clinicianUserId);
    this.context.save(
      "scheduleBlock",
      id,
      { ...current, updatedAt: this.context.now(current.updatedAt) },
      id,
      { reason: "Bloqueio de agenda removido", type: "ScheduleBlockDeleted.v1", tombstone: true },
    );
  }

  holidayPreference() {
    return this.context.find("holidayPreference", holidayPreferenceId)?.entity ?? null;
  }

  updateHolidayPreference(input: unknown) {
    const data = Schema.decodeUnknownSync(updateHolidayPreferenceInputSchema)(input);
    const seen = new Set<string>();
    const overrides = data.overrides.map(({ date, blocked }) => {
      const holiday = Schema.is(calendarDateSchema)(date)
        ? brazilianNationalHolidays(Number(date.slice(0, 4))).find(
            (holidayLocal) => holidayLocal.date === date,
          )
        : undefined;
      if (!holiday || seen.has(date))
        throw new AppError("Informe uma única preferência por feriado.", 400);
      seen.add(date);
      return { ...holiday, blocked };
    });
    return this.context.save(
      "holidayPreference",
      holidayPreferenceId,
      {
        ...data,
        overrides,
        id: holidayPreferenceId,
        updatedAt: this.context.now(this.holidayPreference()?.updatedAt),
      },
      data,
      { reason: "Preferências de feriados atualizadas", type: "HolidayPreferenceUpdated.v1" },
    );
  }

  upcomingHolidays(input: unknown) {
    const { fromDate, days: daysLocal } = Schema.decodeUnknownSync(holidayQuery)(input);
    return upcomingHolidays(fromDate, daysLocal, this.holidayPreference());
  }

  listWaitlist() {
    return this.context
      .list("waitlistEntry")
      .map(({ entity }) => {
        const patient = readWaitlistPatient(this.context, entity.patientId);
        return patient ? { ...entity, patientName: patient.fullName } : null;
      })
      .filter((entry) => entry !== null)
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  private validateWaitlistSelection(clinician?: string | null, service?: string | null) {
    if (clinician) this.requireProfessional(clinician);
    if (service) this.context.require("clinicService", service);
  }

  createWaitlistEntry(input: unknown) {
    const data = Schema.decodeUnknownSync(createWaitlistEntryInputSchema)(input);
    const patient = this.context.patient(data.patientId);
    this.validateWaitlistSelection(data.clinicianUserId, data.serviceId);
    const id = newId();
    const now = this.context.now();
    return this.context.save(
      "waitlistEntry",
      id,
      {
        ...data,
        id,
        patientName: patient.fullName,
        status: "waiting",
        createdAt: now,
        updatedAt: now,
      },
      data,
      { reason: "Paciente incluído na lista de espera", type: "WaitlistEntryCreated.v1" },
    );
  }

  updateWaitlistEntry(id: string, input: unknown) {
    const data = Schema.decodeUnknownSync(updateWaitlist)(input);
    const current = this.context.require("waitlistEntry", id).entity;
    const patient = this.context.patient(current.patientId);
    this.validateWaitlistSelection(data.clinicianUserId, data.serviceId);
    if (
      data.status &&
      data.status !== current.status &&
      !waitlistTransitions[current.status].includes(data.status)
    )
      throw new AppError("Transição de status inválida para a lista de espera.", 409);
    return this.context.save(
      "waitlistEntry",
      id,
      {
        ...current,
        ...data,
        patientName: patient.fullName,
        updatedAt: this.context.now(current.updatedAt),
      },
      data,
      { reason: "Lista de espera atualizada", type: "WaitlistEntryUpdated.v1" },
    );
  }

  removeWaitlistEntry(id: string) {
    const current = this.context.require("waitlistEntry", id).entity;
    this.context.save(
      "waitlistEntry",
      id,
      { ...current, updatedAt: this.context.now(current.updatedAt) },
      id,
      {
        reason: "Registro removido da lista de espera",
        type: "WaitlistEntryDeleted.v1",
        tombstone: true,
      },
    );
  }

  private slotContext(clinicianUserId: string, timeZone?: string) {
    return {
      availability: this.availabilityFor(clinicianUserId),
      blocks: this.blocks(),
      holidayPreference: this.holidayPreference(),
      appointments: this.context.list("appointment").map(({ entity }) => entity),
      timeZone,
      now: Date.now(),
    };
  }

  availableSlots(input: unknown) {
    const query = Schema.decodeUnknownSync(slotsQuery)(input);
    if (
      query.fromDate > query.toDate ||
      Date.parse(query.toDate) - Date.parse(query.fromDate) >= 366 * 86_400_000
    )
      throw new AppError("Informe um período de até 366 dias.", 400);
    this.requireProfessional(query.clinicianUserId);
    const service = query.serviceId
      ? this.context.require("clinicService", query.serviceId).entity
      : null;
    if (
      service &&
      (!service.active ||
        (service.clinicianUserIds.length &&
          !service.clinicianUserIds.includes(query.clinicianUserId)))
    )
      return [];
    const locations = new Set(
      this.listLocations()
        .filter(({ active }) => active)
        .map(({ id }) => id),
    );
    if (query.locationId && !locations.has(query.locationId)) return [];
    return computeAvailableSlots({
      ...query,
      ...this.slotContext(query.clinicianUserId, clinicTimeZone),
      durationMinutes: query.durationMinutes ?? service?.durationMinutes ?? 30,
    }).filter(({ locationId }) => !locationId || locations.has(locationId));
  }

  private reviewConflicts(
    candidate: ScheduleCandidate & { status?: Appointment["status"] | undefined },
  ) {
    // The authenticated actor is already authoritative for their own clinical
    // scope; selecting another professional still requires registry validation.
    if (
      candidate.clinicianUserId !== this.context.actor.id ||
      !roleHasPermission(this.context.actor.role, "clinical:write")
    )
      this.requireProfessional(candidate.clinicianUserId);
    const scope = {
      startsAt: new Date(candidate.startsAt).toISOString(),
      durationMinutes: candidate.durationMinutes,
      clinicianUserId: candidate.clinicianUserId,
      serviceId: candidate.serviceId ?? null,
      locationId: candidate.locationId ?? null,
      appointmentId: candidate.appointmentId ?? null,
      status: candidate.status ?? "scheduled",
    };
    const context = this.slotContext(scope.clinicianUserId, clinicTimeZone);
    const conflicts = detectScheduleConflicts(
      {
        ...scope,
        appointmentId: scope.appointmentId ?? undefined,
      },
      context,
    );
    if (!conflicts.length) return [];
    // Bind acknowledgment to effective resources, status, appointment revision
    // and all current conflicting facts. Only local vault data is read here.
    const reviewKey = this.context.intent({
      scope,
      actorId: this.context.actor.id,
      appointmentVersion: scope.appointmentId
        ? this.context.require("appointment", scope.appointmentId).revision.factId
        : null,
      conflicts: conflicts
        .toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
        .map((conflict) => ({
          ...conflict,
          revision:
            (conflict.kind === "holiday"
              ? context.holidayPreference?.updatedAt
              : conflict.conflictingId
                ? this.context.require(
                    conflict.kind === "appointment_overlap"
                      ? "appointment"
                      : conflict.kind === "outside_availability"
                        ? "scheduleAvailability"
                        : "scheduleBlock",
                    conflict.conflictingId,
                  ).revision.factId
                : null) ?? null,
        })),
    });
    return conflicts.map((conflict) => ({ ...conflict, reviewKey }));
  }

  checkConflicts(input: unknown) {
    const data = Schema.decodeUnknownSync(conflictsInput)(input);
    return this.reviewConflicts({
      ...data,
      clinicianUserId: data.clinicianUserId ?? this.context.actor.id,
    });
  }

  requireBookingReview(
    appointment: Appointment,
    review: AppointmentConflictReview | undefined,
    appointmentId?: string,
  ) {
    const conflicts = this.reviewConflicts({
      startsAt: appointment.startsAt,
      durationMinutes: appointment.durationMinutes,
      clinicianUserId: appointment.clinicianUserId ?? this.context.actor.id,
      serviceId: appointment.serviceId,
      locationId: appointment.locationId,
      appointmentId,
      status: appointment.status,
    });
    if (conflicts.length && review?.reviewKey !== conflicts[0]?.reviewKey)
      throw new AppError(
        "Conflito de agenda. Revise os conflitos atuais e confirme o encaixe com um motivo.",
        409,
      );
    if (!conflicts.length && review)
      throw new AppError("Os conflitos de agenda mudaram. Verifique o horário novamente.", 409);
  }
}

function readWaitlistPatient(context: ClinicalContext, id: string) {
  try {
    return context.patient(id);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return null;
    throw error;
  }
}
