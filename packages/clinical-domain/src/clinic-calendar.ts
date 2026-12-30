import { DateTime } from "effect";

import { clinicTimeZone } from "@pluma/shared/agenda-calendar";
export { clinicTimeZone };

export function clinicDate(instant: string) {
  return DateTime.formatIsoDate(DateTime.makeZonedUnsafe(instant, { timeZone: clinicTimeZone }));
}

export function clinicDayBoundary(date: string, edge: "start" | "end") {
  const time = edge === "start" ? "00:00:00.000" : "23:59:59.999";
  return DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(`${date}T${time}Z`, {
      timeZone: clinicTimeZone,
      adjustForTimeZone: true,
    }),
  );
}
