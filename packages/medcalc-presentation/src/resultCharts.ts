import { Option, Schema } from "effect";
import {
  bmiGrowthChartSchema,
  bmiUniversalResultSchema,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";
import {
  neonatalBilirubinChartSchema,
  neonatalBilirubinInputSchema,
  neonatalBilirubinResultSchema,
  type NeonatalBilirubinResult,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import { MEASURE_TYPE_LABELS } from "./instruments/neonatal-bilirubin";

export interface ChartPoint {
  x: number;
  y: number;
}
export interface ChartSeries {
  id: string;
  label: string;
  points: readonly ChartPoint[];
}
export interface ChartObservation extends ChartPoint {
  id: string;
  label: string;
}
export interface InstrumentChartModel {
  title: string;
  xLabel: string;
  yLabel: string;
  series: readonly ChartSeries[];
  observed: readonly ChartObservation[];
  notes: readonly string[];
}
export type BilirubinMeasurement = NeonatalBilirubinResult["latestMeasurement"];
export type ChartDisplayMode = "percentile" | "zscore";

const measurementLabels = {
  bmi: "IMC (kg/m²)",
  height: "Estatura (cm)",
  length: "Comprimento (cm)",
  weight: "Peso (kg)",
  headCircumference: "Perímetro cefálico (cm)",
};

export function instrumentChartRequest(
  id: string,
  input: Readonly<Record<string, unknown>>,
  value: unknown,
  display: ChartDisplayMode,
): Readonly<Record<string, unknown>> | undefined {
  if (id === "bmi-universal") {
    const result = Schema.decodeUnknownOption(bmiUniversalResultSchema)(value);
    if (
      !Option.isSome(result) ||
      !result.value.isPediatric ||
      result.value.measurementValue === null
    )
      return undefined;
    return {
      operation: "chart",
      sex: input.sex,
      ageMonths: result.value.ageMonths,
      population: result.value.population,
      chartType: result.value.chartType,
      displayMode: display,
    };
  }
  if (id !== "neonatal-bilirubin") return undefined;
  const parsed = Schema.decodeUnknownOption(neonatalBilirubinInputSchema)(input);
  if (!Option.isSome(parsed)) return undefined;
  const request = parsed.value;
  if (request.protocol === "bhutani") return { operation: "chart", protocol: request.protocol };
  return {
    operation: "chart",
    protocol: request.protocol,
    ga: request.ga,
    risk: request.risk,
    ...(request.protocol === "sbp" ? { birthGestationalDays: request.birthGestationalDays } : {}),
    ...(request.protocol === "aap" ? { risingOnPhototherapy: request.risingOnPhototherapy } : {}),
  };
}

export function bilirubinMeasurement(value: unknown): BilirubinMeasurement | null {
  const result = Schema.decodeUnknownOption(neonatalBilirubinResultSchema)(value);
  return Option.isSome(result) ? result.value.latestMeasurement : null;
}

export function presentInstrumentChart(
  id: string,
  value: unknown,
  reference: unknown,
  measurements: readonly BilirubinMeasurement[] = [],
): InstrumentChartModel | null {
  if (id === "bmi-universal") {
    const curve = Schema.decodeUnknownOption(bmiGrowthChartSchema)(value);
    const result = Schema.decodeUnknownOption(bmiUniversalResultSchema)(reference);
    if (!Option.isSome(curve) || !Option.isSome(result)) return null;
    const { ageMonths, measurementValue, chartType } = result.value;
    return {
      title: "Curva de crescimento",
      xLabel: "Idade (meses)",
      yLabel: measurementLabels[chartType],
      notes: [
        curve.value.ageRange.label,
        ...(result.value.growth?.dataSource ? [result.value.growth.dataSource] : []),
      ],
      series: curve.value.curves.map(({ dataKey, label }) => ({
        id: dataKey,
        label,
        points: curve.value.chartData.flatMap(({ age, ...point }) => {
          const y = point[dataKey];
          return typeof y === "number" ? [{ x: age, y }] : [];
        }),
      })),
      observed:
        ageMonths !== null && measurementValue !== null
          ? [{ id: "current", label: "Medida informada", x: ageMonths, y: measurementValue }]
          : [],
    };
  }
  if (id !== "neonatal-bilirubin") return null;
  const parsed = Schema.decodeUnknownOption(neonatalBilirubinChartSchema)(value);
  const current = bilirubinMeasurement(reference);
  if (!Option.isSome(parsed) || !current) return null;
  const data = parsed.value;
  const series =
    data.protocol === "bhutani"
      ? (
          [
            ["percentile40", "P40"],
            ["percentile75", "P75"],
            ["percentile95", "P95"],
          ] as const
        ).map(([key, label]) => ({
          id: key,
          label,
          points: data.bhutaniData.map((point) => ({ x: point.hour, y: point[key] })),
        }))
      : (
          [
            ["phototherapy", "Fototerapia"],
            ["exchange", "Exsanguineotransfusão"],
          ] as const
        ).map(([key, label]) => ({
          id: key,
          label,
          points: Object.entries(data[key])
            .map(([hour, y]) => ({ x: Number(hour), y }))
            .toSorted((a, b) => a.x - b.x),
        }));
  const previous = measurements.filter(
    (sample) =>
      sample.ageHours !== current.ageHours ||
      sample.value !== current.value ||
      sample.type !== current.type,
  );
  return {
    title: "Curva de bilirrubina · " + data.protocol.toUpperCase(),
    xLabel: "Idade pós-natal (horas)",
    yLabel: "Bilirrubina (mg/dL)",
    series,
    observed: [...previous, { ...current, id: "current" }].map((sample) => ({
      id: sample.id,
      label: (sample.id === "current" ? "Em avaliação · " : "") + MEASURE_TYPE_LABELS[sample.type],
      x: sample.ageHours,
      y: sample.value,
    })),
    notes: data.protocol === "bhutani" ? [data.applicability] : [],
  };
}
