import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  nyhaInputSchema,
  type NyhaInput,
} from "@pluma/medcalc-core/apps/cardiovascular/heart-failure-risk/modes/classificacao-funcional-nyha/schema";

export const nyhaOptions = [
  {
    value: "I",
    label:
      "Classe I — Sem limitação para atividade física; atividades habituais não causam dispneia, cansaço ou palpitações.",
  },
  {
    value: "II",
    label:
      "Classe II — Discreta limitação: confortável em repouso, com dispneia, cansaço ou palpitações na atividade habitual.",
  },
  {
    value: "III",
    label:
      "Classe III — Importante limitação: confortável em repouso, com sintomas em atividades menos intensas que as habituais.",
  },
  {
    value: "IV",
    label:
      "Classe IV — Limitação para qualquer atividade física; sintomas de insuficiência cardíaca podem ocorrer em repouso.",
  },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "functionalClass",
    label: "Classe funcional atual",
    placeholder: "Selecione...",
    helper: "Escolha pela atividade que provoca dispneia, cansaço ou palpitações hoje.",
    options: nyhaOptions,
  },
];

export function buildInput(form: SimpleFormState): NyhaInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, nyhaInputSchema);
}
