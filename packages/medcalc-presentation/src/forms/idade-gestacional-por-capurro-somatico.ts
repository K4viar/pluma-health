import { Struct } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { capurroFormFromSchema } from "./capurroFormDefinition";
import {
  capurroSomaticInputSchema,
  type CapurroSomaticInput,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/capurro-gestational-age/modes/idade-gestacional-por-capurro-somatico/schema";

export type CapurroSomaticFormInput = Record<keyof CapurroSomaticInput, string>;

export const INITIAL_CAPURRO_SOMATIC_FORM: CapurroSomaticFormInput = {
  nipple: "",
  skin: "",
  ear: "",
  breast: "",
  plantar: "",
};

export function capurroSomaticFormFromSchema(inputSchema: unknown) {
  return capurroFormFromSchema(inputSchema, Struct.keys(capurroSomaticInputSchema.fields));
}

export function buildCapurroSomaticInput(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
): CapurroSomaticInput | null {
  return parseInput(form, fields).input;
}

export function parseInput(form: SimpleFormState, fields: readonly SimpleCalculatorField[]) {
  return parseSchemaForm(form, fields, capurroSomaticInputSchema);
}
