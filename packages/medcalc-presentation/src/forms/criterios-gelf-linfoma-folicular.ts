import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { gelfCriteria } from "@pluma/medcalc-core/apps/oncology-hematology/criterios-gelf-linfoma-folicular/criteria";
import {
  gelfInputSchema,
  type GelfInput,
} from "@pluma/medcalc-core/apps/oncology-hematology/criterios-gelf-linfoma-folicular/schema";

export const gelfFields: SimpleCalculatorField[] = gelfCriteria.map((criterion) => ({
  kind: "yes-no" as const,
  name: criterion.key,
  label: criterion.label,
  helper: criterion.helper,
  placeholder: "Selecione",
}));

export function buildGelfInput(form: SimpleFormState): GelfInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, gelfFields, gelfInputSchema);
}
