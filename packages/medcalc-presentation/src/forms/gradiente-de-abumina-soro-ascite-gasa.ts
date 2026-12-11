import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  saagInputSchema,
  type SaagInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/gradiente-de-abumina-soro-ascite-gasa/schema";

export const INITIAL_SAAG_FORM_STATE: Record<keyof SaagInput, string> = {
  serumAlbuminGdl: "",
  ascitesAlbuminGdl: "",
};

export function buildSaagInput(form: SimpleFormState): SaagInput | null {
  return parseInput(form).input;
}

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "serumAlbuminGdl",
    label: "Albumina sérica",
    unit: "g/dL",
    placeholder: "3,2",
    min: 0.1,
    max: 8,
    step: 0.1,
  },
  {
    kind: "number",
    name: "ascitesAlbuminGdl",
    label: "Albumina do líquido ascítico",
    unit: "g/dL",
    placeholder: "1,8",
    min: 0,
    max: 8,
    step: 0.1,
  },
];

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, saagInputSchema);
}
