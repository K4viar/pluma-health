import { clinicTimeZone } from "./clinic-calendar";
import type { Appointment } from "@pluma/contracts/appointment";
import type {
  AvailableSlot,
  AvailabilityRange,
  HolidayPreference,
  ScheduleAvailability,
  ScheduleBlock,
  ScheduleConflict,
  Weekday,
} from "@pluma/contracts/clinical/schedule";

const dayMs = 86_400_000;
const minuteMs = 60_000;
const weekdays: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function dateKey(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  return dateKey(Date.parse(date) + days * dayMs);
}

function weekday(date: string): Weekday {
  return weekdays[new Date(date).getUTCDay()] ?? "sun";
}

function calendarClock(timeZone = clinicTimeZone) {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const local = (instant: number) => formatter.format(instant).replace(" ", "T");
  const offset = (instant: number) => Date.parse(local(instant) + "Z") - instant;
  const windows = new Map<string, { start: number; end: number }[]>();
  return {
    date: (instant: number) => local(instant).slice(0, 10),
    windows(date: string, startTime: string, endTime: string) {
      const key = date + startTime + endTime;
      const cached = windows.get(key);
      if (cached) return cached;
      const from = Date.parse(`${date}T${startTime}:00Z`);
      const to = Date.parse(`${date}T${endTime}:00Z`);
      const earliest = from - dayMs;
      const latest = to + dayMs;
      const before = offset(earliest);
      const after = offset(latest);
      const result: { start: number; end: number }[] = [];
      if (before === after) result.push({ start: from - before, end: to - after });
      else {
        let low = earliest;
        let high = latest;
        while (high - low > 1000) {
          const mid = Math.floor((low + high) / 2000) * 1000;
          if (offset(mid) === before) low = mid;
          else high = mid;
        }
        const start = from - before;
        const end = Math.min(to - before, high);
        if (start < end) result.push({ start, end });
        const nextStart = Math.max(from - after, high);
        const nextEnd = to - after;
        if (nextStart < nextEnd) {
          if (result[0]?.end === nextStart) result[0].end = nextEnd;
          else result.push({ start: nextStart, end: nextEnd });
        }
      }
      windows.set(key, result);
      return result;
    },
  };
}

export function scheduleLocalDate(instant: number, timeZone?: string): string {
  return calendarClock(timeZone).date(instant);
}

function easterSunday(year: number): string {
  const cycle = year % 19;
  const century = Math.floor(year / 100);
  const remainder = year % 100;
  const leapCenturies = Math.floor(century / 4);
  const correction = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3);
  const moon = (19 * cycle + century - leapCenturies - correction + 15) % 30;
  const sunday =
    (32 + 2 * (century % 4) + 2 * Math.floor(remainder / 4) - moon - (remainder % 4)) % 7;
  const adjustment = Math.floor((cycle + 11 * moon + 22 * sunday) / 451);
  const day = moon + sunday - 7 * adjustment + 114;
  return dateKey(Date.UTC(year, Math.floor(day / 31) - 1, (day % 31) + 1));
}

export function brazilianNationalHolidays(year: number): { date: string; name: string }[] {
  const easter = easterSunday(year);
  const fixed = (
    [
      ["01-01", "Confraternização Universal"],
      ["04-21", "Tiradentes"],
      ["05-01", "Dia do Trabalho"],
      ["09-07", "Independência do Brasil"],
      ["10-12", "Nossa Senhora Aparecida"],
      ["11-02", "Finados"],
      ["11-15", "Proclamação da República"],
      ["11-20", "Dia da Consciência Negra"],
      ["12-25", "Natal"],
    ] as const
  ).map(([date, name]) => ({ date: `${year}-${date}`, name }));
  return [
    ...fixed,
    { date: addDays(easter, -47), name: "Carnaval" },
    { date: addDays(easter, -2), name: "Sexta-feira Santa" },
    { date: addDays(easter, 60), name: "Corpus Christi" },
  ].toSorted((a, b) => a.date.localeCompare(b.date));
}

export function upcomingHolidays(
  fromDate: string,
  days: number,
  preference: HolidayPreference | null,
) {
  const end = addDays(fromDate, days);
  const holidays = [];
  for (let year = Number(fromDate.slice(0, 4)); year <= Number(end.slice(0, 4)); year++) {
    holidays.push(...brazilianNationalHolidays(year));
  }
  const overrides = new Map(preference?.overrides.map(({ date, blocked }) => [date, blocked]));
  return holidays
    .filter(({ date }) => date >= fromDate && date < end)
    .map(({ date, name }) => ({
      date,
      name,
      blocked: overrides.get(date) ?? preference?.blockNationalHolidaysByDefault ?? false,
    }));
}

type ScheduleAppointment = Pick<
  Appointment,
  "id" | "clinicianUserId" | "startsAt" | "durationMinutes" | "status"
>;

export interface ScheduleSlotContext {
  availability: ScheduleAvailability | null;
  blocks: readonly ScheduleBlock[];
  holidayPreference: HolidayPreference | null;
  appointments: readonly ScheduleAppointment[];
  timeZone?: string | undefined;
  now?: number | undefined;
}

export interface ScheduleCandidate {
  startsAt: string;
  durationMinutes: number;
  clinicianUserId: string;
  serviceId?: string | null | undefined;
  locationId?: string | null | undefined;
  appointmentId?: string | undefined;
}

interface SlotQuery {
  fromDate: string;
  toDate: string;
  clinicianUserId: string;
  durationMinutes: number;
  locationId?: string | null | undefined;
  serviceId?: string | null | undefined;
}

function includesResource(ids: readonly string[], id: string | null | undefined) {
  return ids.length === 0 || (id != null && ids.includes(id));
}

function matchesRange(
  range: AvailabilityRange,
  date: string,
  candidate: Pick<ScheduleCandidate, "locationId" | "serviceId">,
) {
  return (
    range.weekdays.includes(weekday(date)) &&
    includesResource(range.locationIds, candidate.locationId) &&
    includesResource(range.serviceIds, candidate.serviceId)
  );
}

function overlaps(start: number, end: number, otherStart: number, otherEnd: number) {
  return start < otherEnd && otherStart < end;
}

function dateWithinHorizon(
  date: string,
  context: ScheduleSlotContext,
  clock: ReturnType<typeof calendarClock>,
) {
  return (
    context.now === undefined ||
    context.availability === null ||
    date <= addDays(clock.date(context.now), context.availability.maxBookingDaysAhead)
  );
}

function conflictChecks(context: ScheduleSlotContext) {
  const clock = calendarClock(context.timeZone);
  const appointments = context.appointments
    .filter(
      ({ status }) => status === "scheduled" || status === "in_progress" || status === "completed",
    )
    .map((appointment) => {
      const start = Date.parse(appointment.startsAt);
      return { appointment, start, end: start + appointment.durationMinutes * minuteMs };
    });
  const blockedHolidays = new Map<number, Map<string, string>>();
  const overrides = new Map(
    context.holidayPreference?.overrides.map(({ date, blocked }) => [date, blocked]),
  );
  function holidayName(date: string) {
    const year = Number(date.slice(0, 4));
    let calendar = blockedHolidays.get(year);
    if (!calendar) {
      calendar = new Map(
        brazilianNationalHolidays(year)
          .filter(
            (holiday) =>
              overrides.get(holiday.date) ??
              context.holidayPreference?.blockNationalHolidaysByDefault ??
              false,
          )
          .map((holiday) => [holiday.date, holiday.name]),
      );
      blockedHolidays.set(year, calendar);
    }
    return calendar.get(date);
  }
  return {
    clock,
    conflicts(this: void, candidate: ScheduleCandidate): ScheduleConflict[] {
      const start = Date.parse(candidate.startsAt);
      const end = start + candidate.durationMinutes * minuteMs;
      const firstDate = clock.date(start);
      const lastDate = clock.date(end - 1);
      const conflicts: ScheduleConflict[] = [];
      for (const { appointment, start: otherStart, end: otherEnd } of appointments) {
        if (
          appointment.id !== candidate.appointmentId &&
          (!appointment.clinicianUserId ||
            appointment.clinicianUserId === candidate.clinicianUserId) &&
          overlaps(start, end, otherStart, otherEnd)
        ) {
          conflicts.push({
            kind: "appointment_overlap",
            message: "Já existe um agendamento nesse horário.",
            conflictingId: appointment.id,
          });
        }
      }
      for (let date = firstDate; date <= lastDate; date = addDays(date, 1)) {
        const holiday = holidayName(date);
        if (holiday)
          conflicts.push({
            kind: "holiday",
            message: `Data bloqueada por ${holiday}.`,
            conflictingId: null,
          });
        for (const block of context.blocks) {
          if (
            (block.clinicianUserId && block.clinicianUserId !== candidate.clinicianUserId) ||
            (block.locationId && block.locationId !== candidate.locationId)
          )
            continue;
          if (block.external) {
            if (
              !overlaps(
                start,
                end,
                Date.parse(block.external.startsAt),
                Date.parse(block.external.endsAt),
              )
            )
              continue;
          } else if (date < block.startDate || date > block.endDate) continue;
          if (
            !block.external &&
            block.kind === "daily_window" &&
            (!block.startTime ||
              !block.endTime ||
              !block.weekdays.includes(weekday(date)) ||
              !clock
                .windows(date, block.startTime, block.endTime)
                .some((window) => overlaps(start, end, window.start, window.end)))
          )
            continue;
          if (!conflicts.some(({ conflictingId }) => conflictingId === block.id)) {
            conflicts.push({
              kind: block.external ? "google_calendar" : "schedule_block",
              message: block.reason || "Horário bloqueado.",
              conflictingId: block.id,
            });
          }
        }
      }
      const availability = context.availability;
      if (
        availability &&
        (!dateWithinHorizon(firstDate, context, clock) ||
          !availability.ranges.some(
            (range) =>
              matchesRange(range, firstDate, candidate) &&
              clock
                .windows(firstDate, range.startTime, range.endTime)
                .some((window) => start >= window.start && end <= window.end),
          ))
      ) {
        conflicts.push({
          kind: "outside_availability",
          message: "Horário fora da disponibilidade configurada.",
          conflictingId: availability.id,
        });
      }
      return conflicts;
    },
  };
}

export function detectScheduleConflicts(
  candidate: ScheduleCandidate,
  context: ScheduleSlotContext,
): ScheduleConflict[] {
  return conflictChecks(context).conflicts(candidate);
}

export function computeAvailableSlots(input: SlotQuery & ScheduleSlotContext): AvailableSlot[] {
  if (!input.availability || input.durationMinutes <= 0) return [];
  const { clock, conflicts } = conflictChecks(input);
  const slots = new Map<string, AvailableSlot>();
  const duration = input.durationMinutes * minuteMs;
  for (
    let date = input.fromDate;
    date <= input.toDate && dateWithinHorizon(date, input, clock);
    date = addDays(date, 1)
  ) {
    for (const range of input.availability.ranges) {
      const locations =
        input.locationId != null
          ? [input.locationId]
          : range.locationIds.length > 0
            ? range.locationIds
            : [null];
      for (const locationId of locations) {
        if (!matchesRange(range, date, { locationId, serviceId: input.serviceId })) continue;
        for (const window of clock.windows(date, range.startTime, range.endTime)) {
          for (let start = window.start; start + duration <= window.end; start += 15 * minuteMs) {
            if (input.now !== undefined && start < input.now) continue;
            const startsAt = new Date(start).toISOString();
            const key = `${startsAt}|${locationId ?? ""}`;
            if (slots.has(key) || conflicts({ ...input, startsAt, locationId }).length) continue;
            slots.set(key, {
              startsAt,
              endsAt: new Date(start + duration).toISOString(),
              clinicianUserId: input.clinicianUserId,
              locationId,
            });
          }
        }
      }
    }
  }
  return [...slots.values()].toSorted(
    (a, b) =>
      a.startsAt.localeCompare(b.startsAt) ||
      (a.locationId ?? "").localeCompare(b.locationId ?? ""),
  );
}
