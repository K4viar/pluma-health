import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  ccsAnginaInputSchema,
  type CcsAnginaInput,
} from "@pluma/medcalc-core/apps/cardiovascular/graduacao-na-angina-de-peito-ccs/schema";

const ccsAnginaOptions = [
  {
    value: "I",
    label:
      "Classe I — Angina apenas com esforço físico intenso, rápido ou prolongado; atividade comum não provoca sintomas.",
  },
  {
    value: "II",
    label:
      "Classe II — Limitação leve: angina com esforço moderado, como subir escadas ou andar rápido.",
  },
  {
    value: "III",
    label:
      "Classe III — Limitação importante: angina com esforço leve, como caminhar um quarteirão em ritmo habitual.",
  },
  {
    value: "IV",
    label: "Classe IV — Angina em repouso ou com qualquer nível de atividade física.",
  },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "anginaClass",
    label: "Classe CCS",
    placeholder: "Selecione...",
    options: ccsAnginaOptions,
  },
];

export function buildInput(form: SimpleFormState): CcsAnginaInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, ccsAnginaInputSchema);
}
