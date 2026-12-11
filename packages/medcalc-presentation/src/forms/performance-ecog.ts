import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  ecogInputSchema,
  type EcogInput,
} from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/performance-ecog/schema";

export const ecogOptions = [
  { value: "0", label: "0 - Totalmente ativo, sem restrição" },
  {
    value: "1",
    label: "1 - Restrição para esforço intenso; deambula e faz trabalho leve/sedentário",
  },
  { value: "2", label: "2 - Ambulatorial, autocuidado preservado; fora do leito >50% da vigília" },
  { value: "3", label: "3 - Autocuidado limitado; leito/cadeira >50% da vigília" },
  { value: "4", label: "4 - Incapacitado; sem autocuidado; totalmente em leito/cadeira" },
  { value: "5", label: "5 - Óbito" },
];

export const ecogFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "score",
    label: "ECOG",
    placeholder: "Selecione...",
    options: ecogOptions,
  },
];

export function buildEcogInput(form: SimpleFormState): EcogInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, ecogFields, ecogInputSchema);
}
