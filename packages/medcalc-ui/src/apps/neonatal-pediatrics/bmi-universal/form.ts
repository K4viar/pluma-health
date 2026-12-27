import {
  AMBIGUOUS_THOUSANDS_MESSAGE,
  parseUnambiguousFiniteNumber,
} from "@pluma/medcalc-core/shared/lib/numbers";
import { fromIsoDate } from "@pluma/medcalc-core/shared/lib/civilDate";
import type {
  Sex,
  Population,
  MeasurementType,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/types";
import type {
  BmiApplicability,
  BmiEvaluationRequest,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";

export function validateBmiMeasurementNumber(raw: string, label: string): string | undefined {
  if (!raw.trim()) return undefined;
  const parsed = parseUnambiguousFiniteNumber(raw);
  if (parsed.ambiguous) return `${label}: ${AMBIGUOUS_THOUSANDS_MESSAGE}`;
  if (parsed.value === null || parsed.value <= 0)
    return `${label}: informe um número válido maior que zero.`;
  return undefined;
}

export function validateBmiDates(birthDate: string, measurementDate: string, today: string) {
  const birthValid = birthDate !== "" && fromIsoDate(birthDate) !== null;
  const measurementValid = measurementDate !== "" && fromIsoDate(measurementDate) !== null;
  const ageError =
    birthDate && (!birthValid || birthDate > today)
      ? "Informe uma data de nascimento válida, até a data de hoje."
      : null;
  const measurementDateError = !measurementDate
    ? "Informe a data da medida."
    : !measurementValid || measurementDate > today
      ? "Informe uma data da medida válida, até a data de hoje."
      : birthValid && measurementDate < birthDate
        ? "A data da medida não pode anteceder a data de nascimento."
        : null;
  return { ageError, measurementDateError };
}

export function buildBmiEvaluationInput({
  adultReference = "adult",
  applicability,
  birthDate,
  measurementDate,
  chartType,
  headCirc,
  height,
  population,
  sex,
  weight,
}: {
  adultReference?: "adult" | "olderAdult" | "prepregnancy";
  applicability: BmiApplicability | null;
  birthDate: string;
  measurementDate?: string;
  chartType: MeasurementType;
  headCirc: string;
  height: string;
  population: Population;
  sex: Sex;
  weight: string;
}): BmiEvaluationRequest | null {
  const weightKg = readOptionalNumber(weight);
  const heightCm = readOptionalNumber(height);
  const headCircumferenceCm = readOptionalNumber(headCirc);
  const headVisible = applicability?.headCircumferenceAvailable === true;

  if (weightKg === null || heightCm === null || (headVisible && headCircumferenceCm === null))
    return null;

  if (!birthDate) {
    if (population !== "standard" || weightKg === undefined || heightCm === undefined) return null;
    if (adultReference === "prepregnancy")
      return { operation: adultReference, sex, prepregnancyWeightKg: weightKg, heightCm };
    return { operation: adultReference, sex, weightKg, heightCm };
  }

  if (!applicability || !fromIsoDate(birthDate)) return null;
  if (
    measurementDate !== undefined &&
    (!fromIsoDate(measurementDate) || measurementDate < birthDate)
  )
    return null;
  const normalizedChartType =
    !applicability.isPediatric || (chartType === "headCircumference" && !headVisible)
      ? "bmi"
      : chartType;
  const hasRequiredMeasurement =
    normalizedChartType === "bmi"
      ? weightKg !== undefined && heightCm !== undefined
      : normalizedChartType === "height" || normalizedChartType === "length"
        ? heightCm !== undefined
        : normalizedChartType === "weight"
          ? weightKg !== undefined
          : headCircumferenceCm != null;
  if (!hasRequiredMeasurement) return null;

  return {
    ...(weightKg !== undefined ? { weightKg } : {}),
    ...(heightCm !== undefined ? { heightCm } : {}),
    ...(headVisible && headCircumferenceCm != null ? { headCircumferenceCm } : {}),
    sex,
    ageMonths: applicability.ageMonths,
    population,
    chartType: normalizedChartType,
  };
}

const readOptionalNumber = (raw: string) => {
  if (raw.trim() === "") return undefined;
  const parsed = parseUnambiguousFiniteNumber(raw);
  return parsed.value !== null && parsed.value > 0 ? parsed.value : null;
};
