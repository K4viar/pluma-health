import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  chads2InputSchema,
  type Chads2Input,
} from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads2-escore/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "hasCongestiveHeartFailure",
    label: "Insuficiência cardíaca",
    defaultValue: "no",
  },
  { kind: "yes-no", name: "hasHypertension", label: "Hipertensão", defaultValue: "no" },
  { kind: "yes-no", name: "ageAtLeast75", label: "Idade >=75 anos", defaultValue: "no" },
  { kind: "yes-no", name: "hasDiabetes", label: "Diabetes", defaultValue: "no" },
  {
    kind: "yes-no",
    name: "hasPriorStrokeOrTia",
    label: "AVC ou AIT prévio",
    defaultValue: "no",
  },
];

export function buildInput(form: SimpleFormState): Chads2Input | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, chads2InputSchema);
}
