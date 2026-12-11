import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  cargaTabagicaInputSchema,
  type CargaTabagicaInput,
} from "@pluma/medcalc-core/apps/habits-screening-prevention/carga-tabagica/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "cigarettesPerDay",
    label: "Média de cigarros por dia nos períodos fumados",
    helper:
      "Use a média ponderada se o número de cigarros mudou entre períodos; 1 maço padrão = 20 cigarros.",
    placeholder: "20",
    min: 0,
    max: 200,
    step: 1,
  },
  {
    kind: "number",
    name: "yearsSmoked",
    label: "Total de anos fumados",
    helper:
      "Inclua os períodos anteriores mesmo se a pessoa já parou; zero só é válido junto com zero cigarros/dia.",
    placeholder: "10",
    min: 0,
    max: 100,
    step: 0.5,
    unit: "anos",
  },
];

export function buildInput(form: SimpleFormState): CargaTabagicaInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, cargaTabagicaInputSchema);
}
