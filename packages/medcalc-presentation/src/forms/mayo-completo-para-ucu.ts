import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  mayoInputSchema,
  type MayoInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/mayo-completo-para-ucu/schema";

const stoolFrequencyOptions = [
  { value: "0", label: "normal" },
  { value: "1", label: "1 a 2 evacuações/dia acima do habitual" },
  { value: "2", label: "3 a 4 evacuações/dia acima do habitual" },
  { value: "3", label: "mais de 4 evacuações/dia acima do habitual" },
];

const rectalBleedingOptions = [
  { value: "0", label: "nenhum" },
  { value: "1", label: "estrias de sangue em menos da metade das evacuações" },
  { value: "2", label: "sangue evidente nas fezes na maior parte das evacuações" },
  { value: "3", label: "elimina somente sangue, sem fezes" },
];

const endoscopyOptions = [
  { value: "0", label: "normal ou doença inativa" },
  { value: "1", label: "doença leve: eritema, padrão vascular reduzido, friabilidade leve" },
  {
    value: "2",
    label: "doença moderada: eritema marcado, padrão vascular ausente, friabilidade, erosões",
  },
  { value: "3", label: "doença grave: sangramento espontâneo ou ulceração" },
];

const physicianGlobalOptions = [
  { value: "0", label: "normal" },
  { value: "1", label: "doença leve" },
  { value: "2", label: "doença moderada" },
  { value: "3", label: "doença grave" },
];

export const mayoFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "stoolFrequencyScore",
    label: "Frequência evacuatória",
    placeholder: "Selecione o subescore",
    options: stoolFrequencyOptions,
  },
  {
    kind: "select",
    name: "rectalBleedingScore",
    label: "Sangramento retal",
    placeholder: "Selecione o subescore",
    options: rectalBleedingOptions,
  },
  {
    kind: "select",
    name: "endoscopyScore",
    label: "Endoscopia",
    helper:
      "Use o subescore endoscópico Mayo original; nele, friabilidade leve integra a categoria 1.",
    placeholder: "Selecione o subescore",
    options: endoscopyOptions,
  },
  {
    kind: "select",
    name: "physicianGlobalScore",
    label: "Avaliação global médica",
    helper:
      "Integre sintomas registrados, aspecto endoscópico, achados do exame físico e estado funcional do paciente.",
    placeholder: "Selecione o subescore",
    options: physicianGlobalOptions,
  },
];

export function buildMayoInput(form: SimpleFormState): MayoInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, mayoFields, mayoInputSchema, {
    numericSelects: [
      "stoolFrequencyScore",
      "rectalBleedingScore",
      "endoscopyScore",
      "physicianGlobalScore",
    ],
  });
}
