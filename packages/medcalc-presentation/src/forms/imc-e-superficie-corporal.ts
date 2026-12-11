import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  adultBodySizeInputSchema,
  ADULT_BODY_SIZE_MAX_AGE_YEARS,
  ADULT_BODY_SIZE_MAX_HEIGHT_CM,
  ADULT_BODY_SIZE_MAX_WEIGHT_KG,
  ADULT_BODY_SIZE_MIN_AGE_YEARS,
  ADULT_BODY_SIZE_MIN_HEIGHT_CM,
  ADULT_BODY_SIZE_MIN_WEIGHT_KG,
  type AdultBodySizeInput,
} from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/imc-e-superficie-corporal/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    unit: "anos",
    placeholder: "40",
    min: ADULT_BODY_SIZE_MIN_AGE_YEARS,
    max: ADULT_BODY_SIZE_MAX_AGE_YEARS,
  },
  {
    kind: "number",
    name: "heightCm",
    label: "Altura",
    unit: "cm",
    placeholder: "170",
    min: ADULT_BODY_SIZE_MIN_HEIGHT_CM,
    max: ADULT_BODY_SIZE_MAX_HEIGHT_CM,
    step: 0.1,
  },
  {
    kind: "number",
    name: "weightKg",
    label: "Peso",
    unit: "kg",
    placeholder: "70",
    min: ADULT_BODY_SIZE_MIN_WEIGHT_KG,
    max: ADULT_BODY_SIZE_MAX_WEIGHT_KG,
    step: 0.1,
  },
];

export function buildInput(form: SimpleFormState): AdultBodySizeInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, adultBodySizeInputSchema);
}
