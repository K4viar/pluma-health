import { expect, test } from "bun:test";
import type {
  HolidayPreference,
  ScheduleAvailability,
  ScheduleBlock,
} from "@pluma/contracts/clinical/schedule";
import {
  brazilianNationalHolidays,
  computeAvailableSlots,
  detectScheduleConflicts,
  upcomingHolidays,
} from "../src/schedule-slots";

const updatedAt = "2026-11-01T12:00:00.000Z";
const availability: ScheduleAvailability = {
  id: "hours",
  clinicianUserId: "professional",
  maxBookingDaysAhead: 60,
  updatedAt,
  ranges: [
    {
      id: "morning",
      weekdays: ["mon", "tue", "wed", "thu", "fri"],
      startTime: "09:00",
      endTime: "11:00",
      locationIds: ["clinic"],
      serviceIds: ["consultation"],
    },
  ],
};
const block: ScheduleBlock = {
  id: "block",
  clinicianUserId: null,
  locationId: null,
  kind: "full_period",
  startDate: "2026-11-19",
  endDate: "2026-11-19",
  startTime: null,
  endTime: null,
  weekdays: [],
  reason: "Reunião",
  showReasonToPatient: false,
  createdAt: updatedAt,
  updatedAt,
};
const preference: HolidayPreference = {
  id: "holidays",
  blockNationalHolidaysByDefault: true,
  overrides: [],
  updatedAt,
};
const context = {
  availability,
  blocks: [],
  holidayPreference: null,
  appointments: [],
  timeZone: "America/Sao_Paulo",
};
const query = {
  fromDate: "2026-11-19",
  toDate: "2026-11-22",
  clinicianUserId: "professional",
  serviceId: "consultation",
  durationMinutes: 60,
};

test.each([
  [2025, "2025-03-04", "2025-04-18", "2025-06-19"],
  [2026, "2026-02-17", "2026-04-03", "2026-06-04"],
  [2027, "2027-02-09", "2027-03-26", "2027-05-27"],
])("calculates the Brazilian movable dates for %i", (year, carnaval, goodFriday, corpusChristi) => {
  const holidays = brazilianNationalHolidays(year);
  expect(holidays).toContainEqual({ date: carnaval, name: "Carnaval" });
  expect(holidays).toContainEqual({ date: goodFriday, name: "Sexta-feira Santa" });
  expect(holidays).toContainEqual({ date: corpusChristi, name: "Corpus Christi" });
  expect(holidays).toContainEqual({ date: `${year}-11-20`, name: "Dia da Consciência Negra" });
});

test("only offers fitting slots on configured weekdays, services and locations", () => {
  const slots = computeAvailableSlots({ ...query, ...context });
  expect(slots.map(({ startsAt }) => startsAt)).toEqual([
    "2026-11-19T12:00:00.000Z",
    "2026-11-19T12:15:00.000Z",
    "2026-11-19T12:30:00.000Z",
    "2026-11-19T12:45:00.000Z",
    "2026-11-19T13:00:00.000Z",
    "2026-11-20T12:00:00.000Z",
    "2026-11-20T12:15:00.000Z",
    "2026-11-20T12:30:00.000Z",
    "2026-11-20T12:45:00.000Z",
    "2026-11-20T13:00:00.000Z",
  ]);
  expect(slots.every(({ locationId }) => locationId === "clinic")).toBe(true);
  expect(slots[0]?.endsAt).toBe("2026-11-19T13:00:00.000Z");
  expect(computeAvailableSlots({ ...query, ...context, serviceId: "other" })).toEqual([]);
  expect(computeAvailableSlots({ ...query, ...context, locationId: "other" })).toEqual([]);
  expect(
    computeAvailableSlots({ ...query, ...context, now: Date.parse("2026-11-20T12:40:00Z") }).map(
      ({ startsAt }) => startsAt,
    ),
  ).toEqual(["2026-11-20T12:45:00.000Z", "2026-11-20T13:00:00.000Z"]);
});

test("respects full and weekday-specific blocks and a holiday override", () => {
  const daily: ScheduleBlock = {
    ...block,
    id: "daily",
    locationId: "clinic",
    kind: "daily_window",
    startDate: "2026-11-19",
    endDate: "2026-11-22",
    startTime: "10:00",
    endTime: "11:00",
    weekdays: ["fri"],
  };
  const input = { ...query, ...context, blocks: [block, daily], holidayPreference: preference };
  expect(computeAvailableSlots(input)).toEqual([]);
  const unblocked = {
    ...preference,
    overrides: [{ date: "2026-11-20", name: "Dia da Consciência Negra", blocked: false }],
  };
  expect(upcomingHolidays("2026-11-19", 2, unblocked)).toEqual(unblocked.overrides);
  expect(
    computeAvailableSlots({ ...input, holidayPreference: unblocked }).map(
      ({ startsAt }) => startsAt,
    ),
  ).toEqual(["2026-11-20T12:00:00.000Z"]);
  expect(upcomingHolidays("2026-12-31", 2, preference)).toEqual([
    { date: "2027-01-01", name: "Confraternização Universal", blocked: true },
  ]);
});

test("reports independent conflicts, excludes cancelled appointments and supports rescheduling", () => {
  const candidate = {
    startsAt: "2026-11-20T13:30:00Z",
    durationMinutes: 60,
    clinicianUserId: "professional",
    locationId: "clinic",
    serviceId: "consultation",
  };
  const scheduled = { ...candidate, id: "current", status: "scheduled" } as const;
  const conflictContext = {
    ...context,
    appointments: [
      scheduled,
      { ...scheduled, id: "cancelled", status: "cancelled" as const },
      { ...scheduled, id: "other", clinicianUserId: "other" },
      { ...scheduled, id: "adjacent", startsAt: "2026-11-20T14:30:00Z" },
    ],
    holidayPreference: preference,
    blocks: [{ ...block, startDate: "2026-11-20", endDate: "2026-11-20" }],
  };
  expect(
    detectScheduleConflicts(candidate, conflictContext).map(({ kind, conflictingId }) => [
      kind,
      conflictingId,
    ]),
  ).toEqual([
    ["appointment_overlap", "current"],
    ["holiday", null],
    ["schedule_block", "block"],
    ["outside_availability", "hours"],
  ]);
  expect(
    detectScheduleConflicts({ ...candidate, appointmentId: scheduled.id }, conflictContext).map(
      ({ kind }) => kind,
    ),
  ).toEqual(["holiday", "schedule_block", "outside_availability"]);
});

const localSlots = (date: string, startTime: string, endTime: string) =>
  computeAvailableSlots({
    ...query,
    ...context,
    fromDate: date,
    toDate: date,
    timeZone: "America/New_York",
    durationMinutes: 15,
    availability: {
      ...availability,
      ranges: [
        {
          ...availability.ranges[0]!,
          weekdays: ["sun"],
          startTime,
          endTime,
        },
      ],
    },
  }).map((slot) => slot.startsAt);

test("offers real local hours across skipped and repeated wall times", () => {
  expect(localSlots("2026-03-08", "02:30", "03:30")).toEqual([
    "2026-03-08T07:00:00.000Z",
    "2026-03-08T07:15:00.000Z",
  ]);
  expect(localSlots("2026-11-01", "01:30", "01:45")).toEqual([
    "2026-11-01T05:30:00.000Z",
    "2026-11-01T06:30:00.000Z",
  ]);
});
