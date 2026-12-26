import type { CalculatorMetadata } from "../../../registry/contracts";
import type { CalculatorInputReviewItem } from "@pluma/medcalc-presentation";
import { formatSimpleResultCopy } from "@pluma/medcalc-presentation";
import { CHART_TYPES, POPULATIONS } from "./content";
import type { BmiUniversalResult } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";
import type { Sex } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/types";

interface BmiReviewValues {
  patientMode?: string;
  birthDate: string;
  measurementDate?: string;
  weight: string;
  height: string;
  headCirc: string;
  sex: Sex | "";
}

export function getBmiResultInputs(
  result: BmiUniversalResult,
  values: BmiReviewValues,
): CalculatorInputReviewItem[] {
  const type = result.isPediatric ? result.chartType : "bmi";
  return [
    ...(values.birthDate ? [{ label: "Data de Nascimento", value: values.birthDate }] : []),
    ...(values.birthDate && values.measurementDate
      ? [{ label: "Data da medida", value: values.measurementDate }]
      : []),
    ...(result.isPediatric && values.birthDate
      ? [{ label: "Idade utilizada", value: String(result.ageMonths), unit: "meses" }]
      : []),
    ...((type === "bmi" || type === "weight") && values.weight
      ? [
          {
            label: values.patientMode === "prepregnancy" ? "Peso antes da gestação" : "Peso",
            value: values.weight,
            unit: "kg",
          },
        ]
      : []),
    ...((type === "bmi" || type === "height" || type === "length") && values.height
      ? [{ label: "Altura/Comprimento", value: values.height, unit: "cm" }]
      : []),
    ...(type === "headCircumference"
      ? [{ label: "Perímetro Cefálico", value: values.headCirc, unit: "cm" }]
      : []),
    ...(result.isPediatric
      ? [
          { label: "Sexo", value: values.sex === "M" ? "Masculino" : "Feminino" },
          {
            label: "População",
            value: POPULATIONS.find((item) => item.id === result.population)?.name ?? "",
          },
        ]
      : []),
  ];
}

export function formatBmiResultCopy(
  identity: Pick<CalculatorMetadata, "name" | "version" | "references">,
  result: BmiUniversalResult,
  inputs: readonly CalculatorInputReviewItem[],
): string | null {
  if (!result.classification || (result.growth && !result.growth.isValid)) return null;
  const type = result.isPediatric ? result.chartType : "bmi";
  const measurement = CHART_TYPES.find((item) => item.id === type);
  const value = result.isPediatric ? result.measurementValue : result.bmi;
  if (value == null || value <= 0 || !measurement) return null;
  return formatSimpleResultCopy(
    identity,
    {
      title: measurement.name,
      value: value.toFixed(1),
      unit: measurement.unit,
      tone: "neutral",
      interpretation: result.interpretation,
      metrics: [
        { label: "Classificação", value: result.classification.label },
        ...(result.growth?.percentile != null
          ? [{ label: "Percentil", value: `P${result.growth.percentile.toFixed(0)}` }]
          : []),
        ...(result.growth?.zScore != null
          ? [{ label: "Z-score", value: result.growth.zScore.toFixed(2) }]
          : []),
        ...(result.growth?.dataSource ? [{ label: "Fonte", value: result.growth.dataSource }] : []),
      ],
    },
    inputs,
  );
}
