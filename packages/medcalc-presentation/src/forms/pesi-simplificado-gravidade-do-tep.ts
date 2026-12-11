import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  simplifiedPesiInputSchema,
  type SimplifiedPesiInput,
} from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/pesi-simplificado-gravidade-do-tep/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    placeholder: "60",
    min: 18,
    max: 120,
    unit: "anos",
  },
  { kind: "yes-no", name: "cancer", label: "História de câncer" },
  {
    kind: "yes-no",
    name: "chronicCardiopulmonaryDisease",
    label: "História de insuficiência cardíaca ou doença pulmonar crônica",
  },
  {
    kind: "number",
    name: "heartRate",
    label: "Frequência cardíaca",
    placeholder: "90",
    min: 20,
    max: 260,
    unit: "bpm",
  },
  {
    kind: "number",
    name: "systolicBp",
    label: "PAS",
    placeholder: "120",
    min: 40,
    max: 300,
    unit: "mmHg",
  },
  {
    kind: "number",
    name: "oxygenSaturationPercent",
    label: "SpO2",
    placeholder: "96",
    min: 30,
    max: 100,
    step: 0.1,
    unit: "%",
  },
];

export function buildInput(form: SimpleFormState): SimplifiedPesiInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, simplifiedPesiInputSchema);
}
