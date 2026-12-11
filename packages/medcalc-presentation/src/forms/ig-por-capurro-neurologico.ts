import { Struct } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { capurroFormFromSchema } from "./capurroFormDefinition";
import {
  capurroNeurologicInputSchema,
  type CapurroNeurologicInput,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/capurro-gestational-age/modes/ig-por-capurro-neurologico/schema";

export type CapurroNeurologicFormInput = Record<keyof CapurroNeurologicInput, string>;

export const INITIAL_CAPURRO_NEUROLOGIC_FORM: CapurroNeurologicFormInput = {
  skin: "",
  ear: "",
  breast: "",
  plantar: "",
  scarf: "",
  headDrop: "",
};

export function capurroNeurologicFormFromSchema(inputSchema: unknown) {
  return capurroFormFromSchema(inputSchema, Struct.keys(capurroNeurologicInputSchema.fields));
}

export function buildCapurroNeurologicInput(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
): CapurroNeurologicInput | null {
  return parseInput(form, fields).input;
}

export function parseInput(form: SimpleFormState, fields: readonly SimpleCalculatorField[]) {
  return parseSchemaForm(form, fields, capurroNeurologicInputSchema);
}
