import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  appendicitisRiskInputSchema,
  type AppendicitisRiskInput,
} from "@pluma/medcalc-core/apps/emergency-trauma/acute-appendicitis-risk/modes/appendicitis-risk/schema";

export const fields: SimpleCalculatorField[] = [
  { kind: "yes-no", name: "vomiting", label: "Vômitos" },
  { kind: "yes-no", name: "rightLowerQuadrantPain", label: "Dor em fossa ilíaca direita" },
  {
    kind: "select",
    name: "reboundOrDefense",
    label: "Descompressão dolorosa ou defesa muscular",
    options: [
      { value: "none", label: "Ausente" },
      { value: "light", label: "Leve" },
      { value: "medium", label: "Moderada" },
      { value: "strong", label: "Intensa" },
    ],
  },
  {
    kind: "number",
    name: "temperatureC",
    label: "Temperatura corporal",
    placeholder: "37,0",
    unit: "°C",
    min: 25,
    max: 45,
    step: 0.1,
  },
  {
    kind: "number",
    name: "neutrophilPercent",
    label: "Neutrófilos",
    placeholder: "60",
    unit: "%",
    min: 0,
    max: 100,
    step: 0.1,
  },
  {
    kind: "number",
    name: "wbc",
    label: "Leucócitos",
    placeholder: "8,0",
    unit: "×10⁹/L",
    min: 0,
    step: 0.1,
  },
  {
    kind: "number",
    name: "crp",
    label: "Proteína C-reativa (PCR)",
    placeholder: "5",
    unit: "mg/L",
    min: 0,
    step: 0.1,
  },
];

export const INITIAL_APPENDICITIS_RISK_FORM: SimpleFormState = {
  vomiting: "",
  rightLowerQuadrantPain: "",
  reboundOrDefense: "",
  temperatureC: "",
  neutrophilPercent: "",
  wbc: "",
  crp: "",
};

export function buildAppendicitisRiskInput(form: SimpleFormState): AppendicitisRiskInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, appendicitisRiskInputSchema);
}
