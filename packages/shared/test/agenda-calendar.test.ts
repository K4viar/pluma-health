import { expect, test } from "bun:test";
import {
  bucketCalendarAppointments,
  localCalendarDay,
  calendarDays,
  civilDate,
  layoutDayAppointments,
  moveCalendarPeriod,
  timelineFraction,
  timelineStart,
  timelineEnd,
} from "../src/agenda-calendar";

test("week and month views share Monday-first civil-date boundaries", () => {
  expect(calendarDays("week", "2026-11-25")).toEqual([
    "2026-11-23",
    "2026-11-24",
    "2026-11-25",
    "2026-11-26",
    "2026-11-27",
    "2026-11-28",
    "2026-11-29",
  ]);
  const month = calendarDays("month", "2026-11-25");
  expect(month[0]).toBe("2026-10-26");
  expect(month.at(-1)).toBe("2026-12-06");
  expect(month.length % 7).toBe(0);
  expect(civilDate(month[0]!).getDay()).toBe(1);
  expect(moveCalendarPeriod("month", "2026-01-31", 1)).toBe("2026-02-01");
  expect(moveCalendarPeriod("week", "2026-12-30", 1)).toBe("2027-01-06");
  expect(calendarDays("month", "2024-02-15")).toContain("2024-02-29");
});

const item = (id: string, hour: number, minute: number, durationMinutes: number) => ({
  id,
  startsAt: new Date(2026, 10, 25, hour, minute).toISOString(),
  durationMinutes,
});

test("overlapping appointments are assigned non-overlapping lanes, preserving outside-hours records", () => {
  const a = item("a", 9, 0, 60),
    b = item("b", 9, 15, 30);
  const c = item("c", 10, 0, 30),
    d = item("d", 21, 0, 30);
  const result = layoutDayAppointments([d, b, c, a]);
  expect(result.outside.map((x) => x.id)).toEqual(["d"]);
  expect(result.timed.map((x) => [x.appointment.id, x.lane, x.columns])).toEqual([
    ["a", 0, 2],
    ["b", 1, 2],
    ["c", 0, 1],
  ]);
  expect(timelineFraction(timelineStart)).toBe(0);
  expect(timelineFraction(timelineEnd)).toBe(1);
});

const webDay = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

test("appointment bucketing matches local filters at midnight and DST boundaries in original order", () => {
  const days = ["2026-03-07", "2026-03-08", "2026-11-01", "2026-11-02"];
  const appointments = [
    "2026-11-01T01:30:00-05:00",
    "2026-11-01T01:30:00-04:00",
    "2026-03-08T03:05:00-04:00",
    "2026-03-08T00:10:00Z",
    "2026-11-02T00:05:00+03:00",
    "2026-12-31T12:00:00Z",
  ].map((startsAt, id) => ({ id, startsAt }));
  for (const key of [localCalendarDay, webDay]) {
    let calls = 0;
    const buckets = bucketCalendarAppointments(days, appointments, (date) => {
      calls++;
      return key(date);
    });
    expect(calls).toBe(appointments.length);
    for (const day of days)
      expect(buckets.get(day)).toEqual(
        appointments.filter((a) => key(new Date(a.startsAt)) === day),
      );
    expect([...buckets.keys()]).toEqual(days);
  }
});
