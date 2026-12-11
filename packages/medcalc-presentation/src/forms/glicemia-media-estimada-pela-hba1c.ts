import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  estimatedAverageGlucoseInputSchema,
  type EstimatedAverageGlucoseInput,
} from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/glicemia-media-estimada-pela-hba1c/schema";

export const INITIAL_ESTIMATED_AVERAGE_GLUCOSE_FORM_STATE: Record<
  keyof EstimatedAverageGlucoseInput,
  string
> = {
  hba1cPercent: "",
};

export function buildEstimatedAverageGlucoseInput(
  form: SimpleFormState,
): EstimatedAverageGlucoseInput | null {
  return parseInput(form).input;
}

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "hba1cPercent",
    label: "HbA1c",
    unit: "%",
    defaultValue: INITIAL_ESTIMATED_AVERAGE_GLUCOSE_FORM_STATE.hba1cPercent,
    min: 3,
    max: 20,
    step: 0.1,
  },
];

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, estimatedAverageGlucoseInputSchema);
}
