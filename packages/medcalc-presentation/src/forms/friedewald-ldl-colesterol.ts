import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  friedewaldInputSchema,
  type FriedewaldInput,
} from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/friedewald-ldl-colesterol/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "totalCholesterolMgDl",
    label: "Colesterol total",
    unit: "mg/dL",
    placeholder: "220",
    min: 1,
  },
  { kind: "number", name: "hdlMgDl", label: "HDL-C", unit: "mg/dL", placeholder: "50", min: 1 },
  {
    kind: "number",
    name: "triglyceridesMgDl",
    label: "Triglicerídeos",
    unit: "mg/dL",
    placeholder: "150",
    min: 0,
  },
];

export function buildInput(form: SimpleFormState): FriedewaldInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, friedewaldInputSchema);
}
