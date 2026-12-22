export type CalendarPeriod = "day" | "week" | "month";

export const calendarHours = Array.from({ length: 13 }, (_, index) => index + 7);
export const timelineStart = 7 * 60;
export const timelineEnd = 20 * 60;

export function civilDate(day: string) {
  return new Date(day + "T12:00:00");
}

export function localCalendarDay(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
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
  const date = civilDate(day);
  date.setDate(date.getDate() + amount);
  return localCalendarDay(date);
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
  const next = civilDate(day.slice(0, 7) + "-01");
  next.setMonth(next.getMonth() + direction);
  return localCalendarDay(next);
}

export function calendarDayWindow(day: string) {
  const start = new Date(day + "T00:00:00");
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { startsFrom: start.toISOString(), startsBefore: end.toISOString() };
}

export function minutesOfTime(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

export function minuteOfDay(date: Date) {
  return date.getHours() * 60 + date.getMinutes();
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
