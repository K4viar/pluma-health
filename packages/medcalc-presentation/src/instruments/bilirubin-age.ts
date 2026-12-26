import {
  AMBIGUOUS_THOUSANDS_MESSAGE,
  parseUnambiguousFiniteNumber,
} from "@pluma/medcalc-core/shared/lib/numbers";
import { parseLocalDateTime } from "@pluma/medcalc-core/shared/lib/localDateTime";
import { BILIRUBIN_MAX_AGE_HOURS } from "./neonatal-bilirubin";

export function parseBilirubinAgeFields(days: number | string, hours: number | string) {
  const parsedDays = parseUnambiguousFiniteNumber(String(days));
  const parsedHours = parseUnambiguousFiniteNumber(String(hours));
  const fieldErrors: Record<string, string> = {};
  if (parsedDays.ambiguous) {
    fieldErrors["days"] = `Dias completos: ${AMBIGUOUS_THOUSANDS_MESSAGE}`;
  } else if (
    parsedDays.value === null ||
    !Number.isInteger(parsedDays.value) ||
    parsedDays.value < 0
  ) {
    fieldErrors["days"] = "Dias completos: informe um número inteiro não negativo.";
  }
  if (parsedHours.ambiguous) {
    fieldErrors["hours"] = `Horas: ${AMBIGUOUS_THOUSANDS_MESSAGE}`;
  } else if (
    parsedHours.value === null ||
    !Number.isInteger(parsedHours.value) ||
    parsedHours.value < 0 ||
    parsedHours.value > 23
  ) {
    fieldErrors["hours"] = "Horas: informe um número inteiro de 0 a 23.";
  }
  const totalHours =
    parsedDays.value !== null && parsedHours.value !== null
      ? parsedDays.value * 24 + parsedHours.value
      : null;
  if (
    totalHours !== null &&
    (!Number.isFinite(totalHours) || totalHours > BILIRUBIN_MAX_AGE_HOURS)
  ) {
    fieldErrors["days"] =
      `Dias completos: a idade na coleta deve ficar entre 0 e ${BILIRUBIN_MAX_AGE_HOURS} horas.`;
  }
  return {
    days: parsedDays.value,
    hours: parsedHours.value,
    ageHours: Object.keys(fieldErrors).length === 0 ? totalHours : null,
    fieldErrors,
  };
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
    if (totalHours > BILIRUBIN_MAX_AGE_HOURS) {
      return {
        days: "",
        hours: "",
        ageHours: null,
        ageError: `A idade na coleta deve ficar entre 0 e ${BILIRUBIN_MAX_AGE_HOURS} horas.`,
      };
    }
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
      ageError:
        Object.values(parsed.fieldErrors)[0] ??
        "Informe dias completos não negativos e horas inteiras de 0 a 23.",
    };
  return { days, hours, ageHours: parsed.ageHours, ageError: null };
}
