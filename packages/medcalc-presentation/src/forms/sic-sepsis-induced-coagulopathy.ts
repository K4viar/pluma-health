import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  sicInputSchema,
  type SicInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sic-sepsis-induced-coagulopathy/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "plateletCount10e9L",
    label: "Plaquetas",
    placeholder: "180",
    min: 0,
    max: 2000,
    unit: "x10^9/L",
  },
  { kind: "number", name: "inr", label: "INR", placeholder: "1,1", min: 0.5, max: 20, step: 0.01 },
  {
    kind: "number",
    name: "sofaScore",
    label: "SOFA 4 itens",
    placeholder: "0",
    helper: "Some apenas os componentes respiratório, cardiovascular, hepático e renal.",
    min: 0,
    max: 16,
    step: 1,
  },
];

export function buildInput(form: SimpleFormState): SicInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, sicInputSchema);
}
