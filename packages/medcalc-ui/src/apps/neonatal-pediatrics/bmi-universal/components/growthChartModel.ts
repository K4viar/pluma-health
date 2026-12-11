import type { BmiGrowthChart } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";
import type {
  MeasurementType,
  NutritionalStatus,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/types";

function getMeasurementLabel(type: MeasurementType): string {
  return measurementLabels[type];
}

const measurementLabels: Record<MeasurementType, string> = {
  bmi: "IMC (kg/m²)",
  height: "Altura (cm)",
  length: "Comprimento (cm)",
  weight: "Peso (kg)",
  headCircumference: "Perím. Cefálico (cm)",
};

function getValueDomain(chart: BmiGrowthChart, measurementValue: number): [number, number] {
  const plottedValues = chart.chartData
    .flatMap((point) => chart.curves.map((curve) => point[curve.dataKey]))
    .filter((value): value is number => value !== undefined && value > 0);

  if (plottedValues.length === 0) return [10, 30];

  if (measurementValue > 0) plottedValues.push(measurementValue);
  const min = Math.min(...plottedValues);
  const max = Math.max(...plottedValues);
  const padding = (max - min) * 0.15 || 2;
  return [Math.floor((min - padding) * 10) / 10, Math.ceil((max + padding) * 10) / 10];
}

function getPatientColorKey(nutritionalStatus: NutritionalStatus): "danger" | "normal" | "warning" {
  switch (nutritionalStatus) {
    case "severe_underweight":
    case "obese":
      return "danger";
    case "underweight":
    case "overweight":
      return "warning";
    default:
      return "normal";
  }
}

export function buildGrowthChartModel(
  chart: BmiGrowthChart,
  ageMonths: number,
  measurementType: MeasurementType,
  measurementValue: number,
  nutritionalStatus: NutritionalStatus,
) {
  return {
    ...chart,
    patientData: measurementValue > 0 ? [{ age: ageMonths, value: measurementValue }] : [],
    patientColorKey: getPatientColorKey(nutritionalStatus),
    valueDomain: getValueDomain(chart, measurementValue),
    yAxisLabel: getMeasurementLabel(measurementType),
  };
}
