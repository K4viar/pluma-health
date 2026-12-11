import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  abcd2InputSchema,
  type Abcd2Input,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/abcd2-ait/schema";

export const abcd2Fields: SimpleCalculatorField[] = [
  { kind: "number", name: "ageYears", label: "Idade", min: 18, max: 120, unit: "anos" },
  { kind: "number", name: "systolicBp", label: "PAS inicial", min: 40, max: 300, unit: "mmHg" },
  { kind: "number", name: "diastolicBp", label: "PAD inicial", min: 20, max: 200, unit: "mmHg" },
  {
    kind: "select",
    name: "clinicalFeature",
    label: "Manifestação clínica",
    placeholder: "Selecione manifestação...",
    options: [
      { value: "unilateral-weakness", label: "Fraqueza unilateral" },
      { value: "speech-without-weakness", label: "Distúrbio de fala sem fraqueza" },
      { value: "other", label: "Outro sintoma" },
    ],
  },
  {
    kind: "number",
    name: "durationMinutes",
    label: "Duração dos sintomas",
    min: 0,
    max: 1440,
    unit: "min",
  },
  { kind: "yes-no", name: "diabetes", label: "Diabetes conhecido" },
];

export function buildAbcd2Input(form: SimpleFormState): Abcd2Input | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, abcd2Fields, abcd2InputSchema);
}
