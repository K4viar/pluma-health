/**
 * Pure value handling for the native date/time field (UI guides audit
 * F-38/F-60). Internal values stay in the machine formats the rest of the
 * app already validates ("2027-01-15", "14:30", "2027-01-15 14:30",
 * "2027-01-15T14:30", ISO with offset); only the display is Brazilian.
 * An unparseable value is shown as-is, never silently reformatted into a
 * different clinical date.
 */
export type DateFieldFormat = "date" | "time" | "datetime-space" | "datetime-t" | "datetime-offset";

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const TIME = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/u;
const DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/u;

function isRealDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function parseDateTimeParts(
  trimmed: string,
  format: DateFieldFormat,
  offsetMinutes?: number,
): { year: number; month: number; day: number; hour: number; minute: number } | null {
  const match = DATETIME.exec(trimmed);
  if (!match || !isRealDate(+match[1]!, +match[2]!, +match[3]!)) return null;
  if (format === "datetime-offset" && match[6]) {
    const instant = Date.parse(trimmed);
    if (!Number.isFinite(instant)) return null;
    if (offsetMinutes !== undefined) {
      const shifted = new Date(instant - offsetMinutes * 60_000);
      return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        hour: shifted.getUTCHours(),
        minute: shifted.getUTCMinutes(),
      };
    }
    const local = new Date(instant);
    return {
      year: local.getFullYear(),
      month: local.getMonth() + 1,
      day: local.getDate(),
      hour: local.getHours(),
      minute: local.getMinutes(),
    };
  }
  return {
    year: +match[1]!,
    month: +match[2]!,
    day: +match[3]!,
    hour: +match[4]!,
    minute: +match[5]!,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Display text for a stored value; "" when empty, raw value when unparseable. */
export function displayDateValue(
  value: string,
  format: DateFieldFormat,
  offsetMinutes?: number,
): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (format === "time") {
    const match = TIME.exec(trimmed);
    return match ? `${match[1]}:${match[2]}` : trimmed;
  }
  if (format === "date") {
    const match = DATE.exec(trimmed);
    return match && isRealDate(+match[1]!, +match[2]!, +match[3]!)
      ? `${match[3]}/${match[2]}/${match[1]}`
      : trimmed;
  }
  const parts = parseDateTimeParts(trimmed, format, offsetMinutes);
  return parts
    ? `${pad(parts.day)}/${pad(parts.month)}/${parts.year} às ${pad(parts.hour)}:${pad(parts.minute)}`
    : trimmed;
}

/** Picker seed from the current value, or null to seed with today/now. */
export function pickerSeed(
  value: string,
  format: DateFieldFormat,
  offsetMinutes?: number,
): { year: number; month: number; day: number; hour: number; minute: number } | null {
  const trimmed = value.trim();
  if (format === "time") {
    const match = TIME.exec(trimmed);
    return match ? { year: 2000, month: 1, day: 1, hour: +match[1]!, minute: +match[2]! } : null;
  }
  if (format === "date") {
    const match = DATE.exec(trimmed);
    return match && isRealDate(+match[1]!, +match[2]!, +match[3]!)
      ? { year: +match[1]!, month: +match[2]!, day: +match[3]!, hour: 12, minute: 0 }
      : null;
  }
  return parseDateTimeParts(trimmed, format, offsetMinutes);
}

/** Compose the stored value from picked parts, in the requested format. */
export function composeDateValue(
  parts: { year: number; month: number; day: number; hour: number; minute: number },
  format: DateFieldFormat,
  offsetMinutes: number,
): string {
  const date = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  const time = `${pad(parts.hour)}:${pad(parts.minute)}`;
  switch (format) {
    case "date":
      return date;
    case "time":
      return time;
    case "datetime-space":
      return `${date} ${time}`;
    case "datetime-t":
      return `${date}T${time}`;
    case "datetime-offset": {
      const sign = offsetMinutes <= 0 ? "+" : "-";
      const abs = Math.abs(offsetMinutes);
      return `${date}T${time}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
    }
    default:
      throw new Error("Formato de data inválido.");
  }
}
