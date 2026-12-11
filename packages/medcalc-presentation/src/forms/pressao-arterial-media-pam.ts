import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  meanArterialPressureInputSchema,
  type MeanArterialPressureInput,
} from "@pluma/medcalc-core/apps/cardiovascular/pressao-arterial-media-pam/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "systolicBpMmHg",
    label: "Pressão sistólica",
    unit: "mmHg",
    placeholder: "120",
    min: 1,
    max: 400,
    step: 1,
    helper:
      "Use a sistólica e a diastólica da mesma aferição; não digite aqui a PAM mostrada pelo monitor.",
  },
  {
    kind: "number",
    name: "diastolicBpMmHg",
    label: "Pressão diastólica",
    unit: "mmHg",
    placeholder: "80",
    min: 1,
    max: 300,
    step: 1,
  },
];

export function buildInput(form: SimpleFormState): MeanArterialPressureInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, meanArterialPressureInputSchema);
}
