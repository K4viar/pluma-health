import { parsePositiveNumber } from "@pluma/medcalc-core/shared/lib/numbers";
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

export function buildBmiEvaluationInput({
  adultReference = "adult",
  applicability,
  birthDate,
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

const readOptionalNumber = (raw: string) =>
  raw.trim() === "" ? undefined : parsePositiveNumber(raw);
