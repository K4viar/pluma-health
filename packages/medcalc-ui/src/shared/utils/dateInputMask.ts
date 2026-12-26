import { parseLocalDateTime } from "@pluma/medcalc-core/shared/lib/localDateTime";

export { parseLocalDateTime };

export function countDigitsBeforeCursor(raw: string, cursorPosition: number): number {
  return raw.slice(0, cursorPosition).replace(/[^\d]/g, "").length;
}

export function findMaskedCursorPosition(formatted: string, digitsBeforeCursor: number): number {
  if (digitsBeforeCursor <= 0) return 0;

  let digitCount = 0;
  for (let index = 0; index < formatted.length; index += 1) {
    const character = formatted.charAt(index);
    if (/\d/.test(character)) {
      digitCount += 1;
      if (digitCount === digitsBeforeCursor) {
        return index + 1;
      }
    }
  }

  return formatted.length;
}

export function isValidDateParts(day: number, month: number, year: number): boolean {
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;

  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

export function formatPartialDateDigits(cleanDigits: string): string {
  const clean = cleanDigits.slice(0, 8);
  if (clean.length <= 2) return clean;
  if (clean.length <= 4) return `${clean.slice(0, 2)}/${clean.slice(2)}`;
  return `${clean.slice(0, 2)}/${clean.slice(2, 4)}/${clean.slice(4)}`;
}

export function isoDateToDisplay(dateValue: string): string {
  if (!dateValue) return "";

  const [year, month, day] = dateValue.split("-");
  if (!year || !month || !day) return dateValue;
  return `${day}/${month}/${year}`;
}

export function buildIsoDateFromDigits(cleanDigits: string): string | null {
  if (!/^\d{8}$/.test(cleanDigits)) return null;

  const day = Number.parseInt(cleanDigits.slice(0, 2), 10);
  const month = Number.parseInt(cleanDigits.slice(2, 4), 10);
  const year = Number(cleanDigits.slice(4));

  if (!isValidDateParts(day, month, year)) return null;

  return `${cleanDigits.slice(4)}-${cleanDigits.slice(2, 4)}-${cleanDigits.slice(0, 2)}`;
}

export function buildDateInputValue(cleanDigits: string): string {
  return buildIsoDateFromDigits(cleanDigits) ?? formatPartialDateDigits(cleanDigits);
}

export function formatPartialDateTimeDigits(cleanDigits: string): string {
  const clean = cleanDigits.slice(0, 12);
  if (clean.length <= 2) return clean;
  if (clean.length <= 4) return `${clean.slice(0, 2)}/${clean.slice(2)}`;
  if (clean.length <= 8) return `${clean.slice(0, 2)}/${clean.slice(2, 4)}/${clean.slice(4)}`;
  if (clean.length <= 10) {
    return `${clean.slice(0, 2)}/${clean.slice(2, 4)}/${clean.slice(4, 8)} ${clean.slice(8)}`;
  }
  return `${clean.slice(0, 2)}/${clean.slice(2, 4)}/${clean.slice(4, 8)} ${clean.slice(8, 10)}:${clean.slice(10, 12)}`;
}

export function isoDateTimeToDisplay(dateTimeValue: string): string {
  if (!parseLocalDateTime(dateTimeValue)) return dateTimeValue;

  const [datePart, timePart] = dateTimeValue.split("T");
  if (!datePart || !timePart) return "";

  const [year, month, day] = datePart.split("-");
  const [hours, minutes] = timePart.split(":");
  if (!year || !month || !day || !hours || !minutes) return "";

  return `${day}/${month}/${year} ${hours}:${minutes}`;
}

export function buildIsoDateTimeFromDigits(cleanDigits: string): string | null {
  if (!/^\d{12}$/.test(cleanDigits)) return null;
  const value = `${cleanDigits.slice(4, 8)}-${cleanDigits.slice(2, 4)}-${cleanDigits.slice(0, 2)}T${cleanDigits.slice(8, 10)}:${cleanDigits.slice(10, 12)}`;
  return parseLocalDateTime(value) ? value : null;
}

export function buildDateTimeInputValue(cleanDigits: string): string {
  return buildIsoDateTimeFromDigits(cleanDigits) ?? formatPartialDateTimeDigits(cleanDigits);
}

export function readFormattedDateDigits(raw: string, includeTime: boolean): string | undefined {
  const value = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(value);
  const brazilian = /^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}):(\d{2}))?$/.exec(value);
  const date = iso
    ? `${iso[3]}${iso[2]}${iso[1]}`
    : brazilian
      ? `${brazilian[1]}${brazilian[2]}${brazilian[3]}`
      : undefined;
  if (!date) return undefined;
  const [, , , , hours, minutes] = iso ?? brazilian ?? [];
  return includeTime && hours && minutes ? `${date}${hours}${minutes}` : date;
}

export function openCalendarPicker(
  picker: HTMLInputElement | null,
  textInput: HTMLInputElement | null,
) {
  try {
    if (picker?.showPicker) {
      picker.showPicker();
      return;
    }
  } catch {
    // The browser can reject a native picker even when it exposes showPicker.
  }
  textInput?.focus();
}
