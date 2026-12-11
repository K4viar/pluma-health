import type {
  BhutaniPercentilePoint,
  ThresholdMap,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import type { BilirubinMeasurement } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";
import { sortMeasurementsByAge } from "./sharedState";

const DOMAIN_PADDING_HOURS = 6;
const MIN_VISIBLE_SPAN_HOURS = 24;
const DEFAULT_THRESHOLD_CHART_X_DOMAIN: [number, number] = [0, 168];
const DEFAULT_THRESHOLD_CHART_Y_DOMAIN: [number, number] = [0, 25];

export type ThresholdChartMode = "aap" | "bhutani" | "sbp";

export interface ThresholdChartPoint {
  hour: number;
  currentValue?: number;
  percentile95?: number;
  percentile75?: number;
  percentile40?: number;
  phototherapy?: number;
  exchange?: number;
}

export interface ThresholdChartModelInput {
  chartMode: ThresholdChartMode;
  phototherapy?: ThresholdMap;
  exchange?: ThresholdMap;
  bhutaniData?: readonly BhutaniPercentilePoint[];
  currentAgeHours: number;
  measurements: readonly BilirubinMeasurement[];
}

export interface ThresholdChartModel {
  data: ThresholdChartPoint[];
  xDomain: [number, number];
  yDomain: [number, number];
}

function collectThresholdHours(...maps: (ThresholdMap | undefined)[]): number[] {
  const hours = new Set<number>();

  for (const map of maps) {
    if (!map) continue;

    for (const key of Object.keys(map)) {
      const hour = Number(key);
      if (Number.isFinite(hour)) {
        hours.add(hour);
      }
    }
  }

  return Array.from(hours).toSorted((left, right) => left - right);
}

function getThresholdValue(map: ThresholdMap | undefined, hour: number): number | null {
  const value = map?.[String(hour)];
  return typeof value === "number" ? value : null;
}

export function buildThresholdChartData({
  bhutaniData = [],
  chartMode,
  exchange,
  phototherapy,
}: Pick<
  ThresholdChartModelInput,
  "bhutaniData" | "chartMode" | "exchange" | "phototherapy"
>): ThresholdChartPoint[] {
  if (chartMode === "bhutani") return bhutaniData.map((point) => ({ ...point }));

  return collectThresholdHours(phototherapy, exchange).map((hour) => {
    const phototherapyValue = getThresholdValue(phototherapy, hour);
    const exchangeValue = getThresholdValue(exchange, hour);

    return {
      hour,
      ...(phototherapyValue !== null ? { phototherapy: phototherapyValue } : {}),
      ...(exchangeValue !== null ? { exchange: exchangeValue } : {}),
    };
  });
}

export function buildThresholdChartXDomain(
  data: readonly ThresholdChartPoint[],
  currentAgeHours: number,
  measurements: readonly BilirubinMeasurement[],
): [number, number] {
  if (data.length === 0) return DEFAULT_THRESHOLD_CHART_X_DOMAIN;

  const maxDataHour = data.at(-1)?.hour ?? DEFAULT_THRESHOLD_CHART_X_DOMAIN[1];
  const timePoints = [currentAgeHours, ...measurements.map((measurement) => measurement.ageHours)];
  const minPoint = Math.min(...timePoints);
  const maxPoint = Math.max(...timePoints);
  const span = maxPoint - minPoint;
  const effectiveSpan = Math.max(span, MIN_VISIBLE_SPAN_HOURS);
  const center = (minPoint + maxPoint) / 2;

  let minBound = Math.max(
    0,
    Math.min(minPoint - DOMAIN_PADDING_HOURS, center - effectiveSpan / 2 - DOMAIN_PADDING_HOURS),
  );
  let maxBound = Math.min(
    maxDataHour,
    Math.max(maxPoint + DOMAIN_PADDING_HOURS, center + effectiveSpan / 2 + DOMAIN_PADDING_HOURS),
  );

  const minDataHour = data[0]?.hour ?? 0;
  if (maxBound < minDataHour) {
    maxBound = minDataHour + 12;
  }

  if (minBound > maxDataHour) {
    minBound = Math.max(0, maxDataHour - 12);
  }

  return [minBound, maxBound];
}

export function buildThresholdChartYDomain(
  data: readonly ThresholdChartPoint[],
  xDomain: readonly [number, number],
  measurements: readonly BilirubinMeasurement[],
  chartMode: ThresholdChartMode,
): [number, number] {
  if (data.length === 0) return DEFAULT_THRESHOLD_CHART_Y_DOMAIN;

  const [xMin, xMax] = xDomain;
  const visibleData = data.filter((point) => point.hour >= xMin && point.hour <= xMax);

  let maxVisibleBilirubin = 0;
  for (const point of visibleData) {
    if (chartMode === "bhutani") {
      if (typeof point.percentile95 === "number" && point.percentile95 > maxVisibleBilirubin) {
        maxVisibleBilirubin = point.percentile95;
      }
    } else {
      if (typeof point.phototherapy === "number" && point.phototherapy > maxVisibleBilirubin) {
        maxVisibleBilirubin = point.phototherapy;
      }
      if (typeof point.exchange === "number" && point.exchange > maxVisibleBilirubin) {
        maxVisibleBilirubin = point.exchange;
      }
    }
  }

  for (const measurement of measurements) {
    if (
      measurement.ageHours >= xMin &&
      measurement.ageHours <= xMax &&
      measurement.value > maxVisibleBilirubin
    ) {
      maxVisibleBilirubin = measurement.value;
    }
  }

  const ceiling = Math.min(30, Math.ceil(maxVisibleBilirubin + 2.5));
  return [0, Math.max(15, ceiling)];
}

export function buildThresholdChartModel(input: ThresholdChartModelInput): ThresholdChartModel {
  const data = buildThresholdChartData(input);
  const xDomain = buildThresholdChartXDomain(data, input.currentAgeHours, input.measurements);
  const yDomain = buildThresholdChartYDomain(data, xDomain, input.measurements, input.chartMode);

  if (data.length > 0) {
    // Recharts uses one shared row for the numeric-axis tooltip. Align samples by hour.
    const thresholdsByHour = new Map(data.map((point) => [point.hour, point]));
    for (const measurement of sortMeasurementsByAge([...input.measurements])) {
      const threshold = thresholdsByHour.get(measurement.ageHours);
      if (threshold && threshold.currentValue === undefined) {
        threshold.currentValue = measurement.value;
      } else {
        data.push({ hour: measurement.ageHours, currentValue: measurement.value });
      }
    }
    data.sort((left, right) => left.hour - right.hour);
  }

  return { data, xDomain, yDomain };
}
