import { googleCalendarConflictLabel } from "@pluma/client-runtime/google-calendar";

/** Identical conflict lines collapse into one, with the count kept. */
export function groupWarnings(
  warnings: readonly { kind: string; message: string }[],
): { label: string; count: number }[] {
  const groups = new Map<string, number>();
  for (const warning of warnings) {
    const label =
      (warning.kind === "google_calendar" ? googleCalendarConflictLabel + ": " : "") +
      warning.message;
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  return [...groups].map(([label, count]) => ({ label, count }));
}
