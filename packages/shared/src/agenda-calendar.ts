export type CalendarPeriod = "day" | "week" | "month";

export const clinicTimeZone = "America/Sao_Paulo";
const clinicClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: clinicTimeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function clinicLocalDateTime(date: Date) {
  return clinicClock.format(date).replace(" ", "T");
}

// Detect both DST gaps and overlaps instead of silently changing a booking.
function clinicInstants(wall: string) {
  const nominal = Date.parse(wall + ":00Z");
  if (!Number.isFinite(nominal)) return [];
  const offsets = new Set(
    [-36, 0, 36].map((hours) => {
      const sample = nominal + hours * 3_600_000;
      return Date.parse(clinicLocalDateTime(new Date(sample)) + "Z") - sample;
    }),
  );
  return [...offsets]
    .map((offset) => nominal - offset)
    .filter((instant) => clinicLocalDateTime(new Date(instant)).slice(0, 16) === wall)
    .toSorted((a, b) => a - b);
}

export function parseClinicDateTime(wall: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(wall)) return null;
  const instants = clinicInstants(wall);
  return instants.length === 1 ? new Date(instants[0]!) : null;
}

export const calendarHours = Array.from({ length: 13 }, (_, index) => index + 7);
export const timelineStart = 7 * 60;
export const timelineEnd = 20 * 60;

export function civilDate(day: string) {
  return new Date(day + "T12:00:00");
}

export function localCalendarDay(date: Date) {
  return clinicLocalDateTime(date).slice(0, 10);
}

// A month can have 42 tiles. Parse each start once using the view's local date rules;
// appointment chips keep the input order, including repeated local times at DST fallback.
export function bucketCalendarAppointments<T extends { readonly startsAt: string }>(
  days: readonly string[],
  appointments: readonly T[],
  localDay: (date: Date) => string = localCalendarDay,
): ReadonlyMap<string, readonly T[]> {
  const buckets = new Map<string, T[]>();
  for (const day of days) buckets.set(day, []);
  if (!buckets.size) return buckets;
  for (const appointment of appointments)
    buckets.get(localDay(new Date(appointment.startsAt)))?.push(appointment);
  return buckets;
}

export function shiftCalendarDays(day: string, amount: number) {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function monday(day: string) {
  return shiftCalendarDays(day, -((civilDate(day).getDay() + 6) % 7));
}

export function calendarDays(period: CalendarPeriod, day: string): string[] {
  if (period === "week") {
    const first = monday(day);
    return Array.from({ length: 7 }, (_, index) => shiftCalendarDays(first, index));
  }
  if (period === "month") {
    const first = day.slice(0, 7) + "-01";
    const next = civilDate(first);
    next.setMonth(next.getMonth() + 1);
    next.setDate(0);
    const count = next.getDate() + ((civilDate(first).getDay() + 6) % 7);
    return Array.from({ length: Math.ceil(count / 7) * 7 }, (_, index) =>
      shiftCalendarDays(monday(first), index),
    );
  }
  return [day];
}

export function moveCalendarPeriod(period: CalendarPeriod, day: string, direction: number) {
  if (period !== "month") return shiftCalendarDays(day, direction * (period === "week" ? 7 : 1));
  const next = new Date(day.slice(0, 7) + "-01T12:00:00Z");
  next.setUTCMonth(next.getUTCMonth() + direction);
  return next.toISOString().slice(0, 10);
}

function beginning(date: string) {
  for (let minute = 0; minute < 24 * 60; minute++) {
    const wall =
      date +
      "T" +
      String(Math.floor(minute / 60)).padStart(2, "0") +
      ":" +
      String(minute % 60).padStart(2, "0");
    const instant = clinicInstants(wall)[0];
    if (instant !== undefined) return new Date(instant).toISOString();
  }
  throw new Error("Data inválida no fuso da clínica.");
}
export function calendarDayWindow(day: string) {
  return { startsFrom: beginning(day), startsBefore: beginning(shiftCalendarDays(day, 1)) };
}

export function minutesOfTime(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

export function minuteOfDay(date: Date) {
  return minutesOfTime(clinicLocalDateTime(date).slice(11, 16));
}

export function timelineFraction(minutes: number) {
  return (minutes - timelineStart) / (timelineEnd - timelineStart);
}

type TimedAppointment = { startsAt: string; durationMinutes: number };
type Placement<T> = { appointment: T; start: number; end: number; lane: number; columns: number };

export function layoutDayAppointments<T extends TimedAppointment>(appointments: readonly T[]) {
  const sorted = appointments.toSorted((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const outside: T[] = [];
  const positions: Array<Omit<Placement<T>, "columns"> & { group: number }> = [];
  const laneEnds: number[] = [];
  const groupColumns: number[] = [];
  let group = -1;
  for (const appointment of sorted) {
    const start = minuteOfDay(new Date(appointment.startsAt));
    if (start < timelineStart || start >= timelineEnd) {
      outside.push(appointment);
      continue;
    }
    const end = Math.max(start + 30, start + appointment.durationMinutes);
    if (!laneEnds.some((laneEnd) => laneEnd > start)) {
      laneEnds.length = 0;
      group++;
    }
    const available = laneEnds.findIndex((laneEnd) => laneEnd <= start);
    const lane = available === -1 ? laneEnds.length : available;
    laneEnds[lane] = end;
    groupColumns[group] = laneEnds.length;
    positions.push({ appointment, start, end, lane, group });
  }
  const timed: Placement<T>[] = positions.map(
    ({ group: index, appointment, start, end, lane }) => ({
      appointment,
      start,
      end,
      lane,
      columns: groupColumns[index] ?? 1,
    }),
  );
  return { timed, outside };
}
