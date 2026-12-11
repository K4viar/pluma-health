import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import { parseQtcForm, type QtcFormInput } from "./form";
import type { QtcResult } from "@pluma/medcalc-core/apps/cardiovascular/qtc-arrhythmia-risk/modes/qtc/schema";
import { formulaLabels, formulaNames } from "@pluma/medcalc-presentation/instruments/qtc";

export { formulaLabels, formulaNames };

export function qtcReview(input: QtcFormInput) {
  const parsed = parseQtcForm(input);
  const fields = [
    { key: "ageYears", id: "qtc-age", label: "Idade" },
    { key: "qtMs", id: "qtc-qt", label: "QT medido" },
    { key: "qrsDurationMs", id: "qtc-qrs", label: "Duração do QRS" },
    { key: "rhythmContext", id: "qtc-rhythm", label: "Contexto do ritmo" },
    { key: "sex", id: "qtc-sex", label: "Sexo" },
    ...(input.rateMode === "heart-rate"
      ? [{ key: "heartRate", id: "qtc-hr", label: "Frequência cardíaca" }]
      : [{ key: "rrMs", id: "qtc-rr", label: "Intervalo RR" }]),
  ] as const;
  return fields
    .filter((field) => parsed.fieldErrors[field.key])
    .map((field) => {
      const value = input[field.key];
      return {
        controlId: field.id,
        label: field.label,
        kind:
          typeof value === "string" && value.trim() === ""
            ? ("missing" as const)
            : ("invalid" as const),
      };
    });
}
export function qtcInputs(input: QtcFormInput) {
  return [
    { label: "Idade", value: input.ageYears, unit: "anos" },
    { label: "QT medido", value: input.qtMs, unit: "ms" },
    { label: "Duração do QRS", value: input.qrsDurationMs, unit: "ms" },
    {
      label: "Contexto do ritmo",
      value:
        input.rhythmContext === "regular-unpaced"
          ? "Regular, sem estimulação"
          : "Irregular ou estimulado",
    },
    { label: "Sexo", value: input.sex === "male" ? "Homem" : "Mulher" },
    ...(input.rateMode === "heart-rate"
      ? [{ label: "Frequência cardíaca", value: input.heartRate, unit: "bpm" }]
      : [{ label: "Intervalo RR", value: input.rrMs, unit: "ms" }]),
  ];
}
export function qtcCopy(
  meta: { name: string; version: string; references: readonly string[] },
  input: QtcFormInput,
  result: QtcResult,
) {
  return formatClinicalResultCopy({
    ...meta,
    results: [
      {
        label: `QTc principal por ${formulaLabels[result.primaryFormula]}`,
        value: String(result.primaryQtc),
        unit: "ms",
      },
      ...formulaNames.map((key) => ({
        label: formulaLabels[key],
        value: String(result.formulas[key]),
        unit: "ms",
      })),
    ],
    inputs: qtcInputs(input),
    interpretation: result.interpretation,
  });
}
