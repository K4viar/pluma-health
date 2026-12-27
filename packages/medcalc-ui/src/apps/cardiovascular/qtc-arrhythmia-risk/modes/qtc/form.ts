import type { SimpleCalculatorField, SimpleFormState } from "@pluma/medcalc-presentation";
import { parseSchemaForm } from "@pluma/medcalc-presentation";

import {
  qtcHeartRateInputSchema,
  qtcRrInputSchema,
  type QtcInput,
} from "@pluma/medcalc-core/apps/cardiovascular/qtc-arrhythmia-risk/modes/qtc/schema";

export type QtcRateMode = "heart-rate" | "rr";

export type QtcFormInput = {
  ageYears: string;
  qtMs: string;
  qrsDurationMs: string;
  rhythmContext: QtcInput["rhythmContext"] | "";
  sex: QtcInput["sex"] | "";
  rateMode: QtcRateMode;
  heartRate: string;
  rrMs: string;
} & SimpleFormState;

export const INITIAL_QTC_FORM: QtcFormInput = {
  ageYears: "",
  qtMs: "",
  qrsDurationMs: "",
  rhythmContext: "",
  sex: "",
  rateMode: "heart-rate",
  heartRate: "",
  rrMs: "",
};

const sexValues = ["male", "female"] as const;

const qtcFields: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageYears", label: "Idade" },
  { kind: "number", name: "qtMs", label: "QT medido" },
  { kind: "number", name: "qrsDurationMs", label: "Duração do QRS" },
  {
    kind: "select",
    name: "rhythmContext",
    label: "Contexto do ritmo",
    options: [
      { value: "regular-unpaced", label: "Regular, sem estimulação" },
      { value: "irregular-or-ventricular-paced", label: "Irregular ou estimulado" },
    ],
  },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    options: sexValues.map((value) => ({ value, label: value })),
  },
];

export function parseQtcForm(input: QtcFormInput) {
  const hasHeartRate = input.heartRate.trim() !== "";
  const hasRr = input.rrMs.trim() !== "";
  if (hasHeartRate && hasRr) {
    const message = "Informe frequência cardíaca ou intervalo RR, não ambos.";
    return {
      input: null,
      status: "invalid" as const,
      fieldErrors: {
        heartRate: `Frequência cardíaca: ${message}`,
        rrMs: `Intervalo RR: ${message}`,
      },
      formErrors: [message],
      issues: [
        { path: ["heartRate"], code: "custom", message },
        { path: ["rrMs"], code: "custom", message },
      ],
    };
  }
  const rateField: SimpleCalculatorField =
    input.rateMode === "heart-rate"
      ? { kind: "number", name: "heartRate", label: "Frequência cardíaca" }
      : { kind: "number", name: "rrMs", label: "Intervalo RR" };
  const schema = input.rateMode === "heart-rate" ? qtcHeartRateInputSchema : qtcRrInputSchema;
  return parseSchemaForm<QtcInput>(input, [...qtcFields, rateField], schema, {
    fieldPaths: { heartRate: rateField.name, rrMs: rateField.name },
  });
}

export function buildQtcInput(input: QtcFormInput): QtcInput | null {
  return parseQtcForm(input).input;
}
