import { parseFiniteNumber } from "@pluma/medcalc-core/shared/lib/numbers";
import { parseLocalDateTime } from "@pluma/medcalc-core/shared/lib/localDateTime";

export function parseBilirubinAgeFields(days: number | string, hours: number | string) {
  const parsedDays = parseFiniteNumber(String(days));
  const parsedHours = parseFiniteNumber(String(hours));
  const fieldErrors: Record<string, string> = {};
  if (parsedDays === null || !Number.isInteger(parsedDays) || parsedDays < 0) {
    fieldErrors["days"] = "Dias completos: informe um número inteiro não negativo.";
  }
  if (
    parsedHours === null ||
    !Number.isInteger(parsedHours) ||
    parsedHours < 0 ||
    parsedHours > 23
  ) {
    fieldErrors["hours"] = "Horas: informe um número inteiro de 0 a 23.";
  }
  const totalHours =
    parsedDays !== null && parsedHours !== null ? parsedDays * 24 + parsedHours : null;
  if (totalHours !== null && !Number.isFinite(totalHours)) {
    fieldErrors["days"] = "Dias completos: informe um valor que produza uma idade finita em horas.";
  }
  return { days: parsedDays, hours: parsedHours, ageHours: totalHours, fieldErrors };
}

export function resolveBilirubinAge(
  input: { days: number | string; hours: number | string; birthDateTime: string },
  now: Date,
): {
  days: number | string;
  hours: number | string;
  ageHours: number | null;
  ageError: string | null;
} {
  const { days, hours, birthDateTime } = input;
  if (birthDateTime) {
    const birth = parseLocalDateTime(birthDateTime);
    const difference = birth ? now.getTime() - birth.getTime() : Number.NaN;
    if (!Number.isFinite(difference) || difference < 0)
      return {
        days: "",
        hours: "",
        ageHours: null,
        ageError: "Informe data e hora de nascimento válidas, sem data futura.",
      };
    const totalHours = Math.floor(difference / 3_600_000);
    return {
      days: Math.floor(totalHours / 24),
      hours: totalHours % 24,
      ageHours: totalHours,
      ageError: null,
    };
  }
  if (String(days).trim() === "" || String(hours).trim() === "")
    return { days, hours, ageHours: null, ageError: null };
  const parsed = parseBilirubinAgeFields(days, hours);
  if (
    parsed.days === null ||
    parsed.hours === null ||
    Object.keys(parsed.fieldErrors).length > 0 ||
    parsed.ageHours === null
  )
    return {
      days,
      hours,
      ageHours: null,
      ageError: "Informe dias completos não negativos e horas inteiras de 0 a 23.",
    };
  return { days, hours, ageHours: parsed.ageHours, ageError: null };
}
