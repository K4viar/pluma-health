import type { MeasurementDisplay } from "./content";
import type { FetalBiometryResult } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/schema";

type ReviewItem = {
  controlId: string;
  label: string;
  kind: "missing" | "invalid";
  onReview?: () => void;
};
export function getFetalBiometryReviewItems(
  weeks: string,
  days: string,
  errors: Record<string, string>,
  measurements: readonly MeasurementDisplay[],
  review?: (category: string, id: string) => void,
): ReviewItem[] {
  const age: ReviewItem[] = [
    { value: weeks, key: "gaWeeks", controlId: "fetal-biometry-ga-weeks", label: "Semanas" },
    { value: days, key: "gaDays", controlId: "fetal-biometry-ga-days", label: "Dias" },
  ].flatMap(({ value, key, controlId, label }): ReviewItem[] => {
    if (!value.trim()) return [{ controlId, label, kind: "missing" }];
    if (errors[key]) return [{ controlId, label, kind: "invalid" }];
    return [];
  });
  const invalid: ReviewItem[] = measurements
    .filter((measure) => errors[measure.id])
    .map((measure) => ({
      controlId: `fetal-biometry-measurement-${measure.id}`,
      label: measure.namePt,
      kind: "invalid",
      ...(review ? { onReview: () => review(measure.category, measure.id) } : {}),
    }));
  return [...age, ...invalid];
}

type CopyMeasure = Pick<
  FetalBiometryResult["results"][number],
  "value" | "unit" | "percentile" | "zScore" | "isExtrapolated" | "isOutOfRange"
>;
export function fetalMeasurementCopyValue(
  item: CopyMeasure,
  status = "",
  percentile = String(item.percentile),
  z = String(item.zScore),
  measurement?: Pick<MeasurementDisplay, "minGa" | "maxGa">,
) {
  const range = measurement
    ? `Faixa validada: ${measurement.minGa}-${measurement.maxGa} semanas`
    : "";
  return [
    `${item.value} ${item.unit}; P${percentile}; Z ${z}`,
    range,
    status,
    item.isExtrapolated ? "Extrapolado fora da faixa gestacional de referência" : "",
    item.isOutOfRange ? "Fora do limite técnico de plausibilidade" : "",
  ]
    .filter(Boolean)
    .join("; ");
}
