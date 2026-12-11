import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  idealPao2InputSchema,
  type IdealPao2Input,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/pao2-ideal-pela-idade/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    placeholder: "70",
    min: 18,
    max: 120,
    step: 1,
    unit: "anos",
  },
];

export function buildInput(form: SimpleFormState): IdealPao2Input | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, idealPao2InputSchema);
}
