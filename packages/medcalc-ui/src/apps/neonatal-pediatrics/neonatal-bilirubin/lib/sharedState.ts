import type {
  BilirubinMeasurement,
  BilirubinMeasurementList,
  LatestBilirubinMeasurement,
  MeasureType,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";
import { ageHours, mgPerDl } from "@pluma/medcalc-core/shared/lib/units";
import {
  BILIRUBIN_MAX_AGE_HOURS,
  parseBilirubinValue,
} from "@pluma/medcalc-presentation/instruments/neonatal-bilirubin";
export {
  parseBilirubinAgeFields,
  resolveBilirubinAge,
} from "@pluma/medcalc-presentation/instruments/bilirubin-age";

export function sortMeasurementsByAge(
  measurements: BilirubinMeasurementList,
): BilirubinMeasurement[] {
  return measurements
    .map((measurement, index) => ({ measurement, index }))
    .toSorted((a, b) => a.measurement.ageHours - b.measurement.ageHours || a.index - b.index)
    .map(({ measurement }) => measurement);
}

export function getLatestMeasurement(
  measurements: BilirubinMeasurementList,
): LatestBilirubinMeasurement {
  if (measurements.length === 0) return null;
  return sortMeasurementsByAge(measurements).at(-1) ?? null;
}

export function getChartBaselineAge(
  ageHoursLocal: number | null,
  latestMeasurement: LatestBilirubinMeasurement,
): number {
  return latestMeasurement?.ageHours ?? ageHoursLocal ?? 0;
}

export function createMeasurement(input: {
  rawValue: string;
  ageHours: number | null;
  measureType: MeasureType;
  birthDateTime: string;
  days: number | string;
  hours: number | string;
}): BilirubinMeasurement | null {
  if (
    input.ageHours === null ||
    !Number.isFinite(input.ageHours) ||
    input.ageHours < 0 ||
    input.ageHours > BILIRUBIN_MAX_AGE_HOURS
  ) {
    return null;
  }
  if (!input.birthDateTime && (input.days === "" || input.hours === "")) {
    return null;
  }

  const parsed = parseBilirubinValue(input.rawValue);
  if (parsed.value === null) {
    return null;
  }

  return {
    id: Date.now().toString(),
    ageHours: ageHours(input.ageHours),
    value: mgPerDl(parsed.value),
    unit: "mg/dL",
    type: input.measureType,
  };
}
