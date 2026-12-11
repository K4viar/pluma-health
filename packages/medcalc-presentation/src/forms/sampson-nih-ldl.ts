import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { sampsonInputSchema } from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/sampson-nih-ldl/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "totalCholesterolMgDl",
    label: "Colesterol total",
    unit: "mg/dL",
    min: 0,
  },
  { kind: "number", name: "hdlMgDl", label: "HDL-C", unit: "mg/dL", min: 0 },
  { kind: "number", name: "triglyceridesMgDl", label: "Triglicerídeos", unit: "mg/dL", min: 0 },
];

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, sampsonInputSchema);
}
