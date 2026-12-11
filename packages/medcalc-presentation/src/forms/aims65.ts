import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  aims65InputSchema,
  type Aims65Input,
} from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/aims65/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "albuminGdl",
    label: "Albumina",
    placeholder: "3,2",
    min: 0.5,
    max: 8,
    step: 0.1,
    unit: "g/dL",
  },
  { kind: "number", name: "inr", label: "INR", placeholder: "1,2", min: 0.5, max: 20, step: 0.1 },
  {
    kind: "yes-no",
    name: "alteredMentalStatus",
    label: "Estado mental alterado",
    helper:
      "Considere alteração documentada, como desorientação, letargia, estupor ou coma; tabelas clínicas usam GCS <14.",
    placeholder: "Selecione",
  },
  {
    kind: "number",
    name: "systolicBp",
    label: "PAS",
    placeholder: "110",
    min: 40,
    max: 300,
    unit: "mmHg",
  },
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    helper: "AIMS65 foi validado em adultos.",
    placeholder: "64",
    min: 18,
    max: 120,
    unit: "anos",
  },
];

export function buildInput(form: SimpleFormState): Aims65Input | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, aims65InputSchema);
}
