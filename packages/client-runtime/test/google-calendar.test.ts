import { expect, test } from "bun:test";
import type { ScheduleBlock } from "@pluma/contracts/clinical/schedule";
import { googleBlockMinutes, googleBlockOnDay } from "../src/google-calendar";

test("Google busy block clipping uses clinic midnight, not renderer globals or device timezone", () => {
  const block: ScheduleBlock = {
    id: crypto.randomUUID(),
    clinicianUserId: "synthetic-clinician",
    locationId: null,
    kind: "full_period",
    external: {
      source: "google_calendar",
      startsAt: "2026-11-25T02:45:00Z",
      endsAt: "2026-11-25T03:20:00Z",
    },
    startDate: "2026-11-24",
    endDate: "2026-11-25",
    startTime: null,
    endTime: null,
    weekdays: [],
    reason: "Consulta sintética",
    showReasonToPatient: false,
    createdAt: "2026-11-24T10:00:00Z",
    updatedAt: "2026-11-24T10:00:00Z",
  };
  expect(googleBlockOnDay(block, "2026-11-23")).toBe(false);
  expect(googleBlockOnDay(block, "2026-11-24")).toBe(true);
  expect(googleBlockOnDay(block, "2026-11-25")).toBe(true);
  expect(googleBlockOnDay(block, "2026-11-26")).toBe(false);
  expect(googleBlockMinutes(block, "2026-11-24")).toEqual({ start: 23 * 60 + 45, end: 24 * 60 });
  expect(googleBlockMinutes(block, "2026-11-25")).toEqual({ start: 0, end: 20 });
});
