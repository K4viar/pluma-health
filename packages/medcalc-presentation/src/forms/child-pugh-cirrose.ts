import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  childPughInputSchema,
  type ChildPughInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/child-pugh-cirrose/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "bilirubinMgDl",
    label: "Bilirrubina total",
    min: 0.1,
    max: 80,
    step: 0.1,
    unit: "mg/dL",
  },
  {
    kind: "number",
    name: "albuminGdl",
    label: "Albumina sérica",
    min: 0.1,
    max: 8,
    step: 0.1,
    unit: "g/dL",
  },
  { kind: "number", name: "inr", label: "INR", min: 0.5, max: 20, step: 0.1 },
  {
    kind: "select",
    name: "ascites",
    label: "Ascite",
    placeholder: "Selecione a categoria",
    helper: "Considere a intensidade da ascite e o controle com medicamentos.",
    options: [
      { value: "none", label: "Ausente" },
      { value: "mild", label: "Discreta ou controlada com medicamentos" },
      { value: "moderate-severe", label: "Moderada a acentuada ou mal controlada" },
    ],
  },
  {
    kind: "select",
    name: "encephalopathy",
    label: "Encefalopatia hepática",
    placeholder: "Selecione a categoria",
    helper: "Selecione o grau atual de encefalopatia.",
    options: [
      { value: "none", label: "Ausente" },
      { value: "grade-1-2", label: "Grau I–II" },
      { value: "grade-3-4", label: "Grau III–IV" },
    ],
  },
];

export function buildInput(form: SimpleFormState): ChildPughInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, childPughInputSchema);
}
