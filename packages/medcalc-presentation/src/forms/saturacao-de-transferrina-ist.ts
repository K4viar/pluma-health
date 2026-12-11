import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  transferrinSaturationInputSchema,
  type TransferrinSaturationInput,
} from "@pluma/medcalc-core/apps/oncology-hematology/saturacao-de-transferrina-ist/schema";

export function buildTransferrinSaturationInput(
  form: SimpleFormState,
): TransferrinSaturationInput | null {
  return parseInput(form).input;
}

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "serumIronUgDl",
    label: "Ferro sérico",
    unit: "µg/dL",
    placeholder: "90",
    min: 0,
    max: 1000,
  },
  {
    kind: "number",
    name: "tibcUgDl",
    label: "CTLF / TIBC",
    unit: "µg/dL",
    placeholder: "300",
    min: 1,
    max: 2000,
  },
];

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, transferrinSaturationInputSchema);
}
