import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  framinghamInputSchema,
  type FraminghamInput,
} from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/framingham-risco-de-doenca-cardiovascular/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    placeholder: "Selecione...",
    options: [
      { value: "male", label: "Masculino" },
      { value: "female", label: "Feminino" },
    ],
  },
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    placeholder: "55",
    unit: "anos",
    min: 30,
    max: 74,
    step: 1,
  },
  {
    kind: "number",
    name: "totalCholesterolMgDl",
    label: "Colesterol total",
    placeholder: "213",
    unit: "mg/dL",
    min: 100,
    max: 405,
    step: 1,
  },
  {
    kind: "number",
    name: "hdlCholesterolMgDl",
    label: "HDL colesterol",
    placeholder: "50",
    unit: "mg/dL",
    min: 10,
    max: 120,
    step: 1,
  },
  {
    kind: "number",
    name: "systolicBpMmHg",
    label: "Pressão sistólica",
    placeholder: "120",
    unit: "mmHg",
    min: 90,
    max: 200,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "isTreatedForBloodPressure",
    label: "Em tratamento para pressão arterial",
  },
  { kind: "yes-no", name: "isSmoker", label: "Tabagismo atual" },
  { kind: "yes-no", name: "hasDiabetes", label: "Diabetes mellitus" },
];

export function buildInput(form: SimpleFormState): FraminghamInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, framinghamInputSchema);
}
