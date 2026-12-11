import type { SimpleCalculatorField, SimpleFormState, SimpleFormValue } from "../index";
import { parseSchemaForm } from "../index";

import {
  harveyBradshawInputSchema,
  type HarveyBradshawInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/harvey-bradshaw-para-doenca-de-crohn/schema";

const wellBeingOptions = [
  { value: "0", label: "Muito bem (0)" },
  { value: "1", label: "Levemente abaixo do normal (1)" },
  { value: "2", label: "Ruim (2)" },
  { value: "3", label: "Muito ruim (3)" },
  { value: "4", label: "Péssimo (4)" },
];

const abdominalPainOptions = [
  { value: "0", label: "Nenhuma (0)" },
  { value: "1", label: "Leve (1)" },
  { value: "2", label: "Moderada (2)" },
  { value: "3", label: "Intensa (3)" },
];

const abdominalMassOptions = [
  { value: "0", label: "Nenhuma (0)" },
  { value: "1", label: "Duvidosa (1)" },
  { value: "2", label: "Definida (2)" },
  { value: "3", label: "Definida e dolorosa (3)" },
];

export const INITIAL_HARVEY_BRADSHAW_FORM_STATE = {
  wellBeingScore: "",
  abdominalPainScore: "",
  liquidStoolsPerDay: "",
  abdominalMassScore: "",
  hasArthralgia: undefined,
  hasUveitis: undefined,
  hasErythemaNodosum: undefined,
  hasAphthousUlcers: undefined,
  hasPyodermaGangrenosum: undefined,
  hasAnalFissure: undefined,
  hasNewFistula: undefined,
  hasAbscess: undefined,
} satisfies Record<keyof HarveyBradshawInput, SimpleFormValue>;

export const harveyBradshawFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "wellBeingScore",
    label: "Bem-estar geral no dia anterior",
    placeholder: "Selecione o bem-estar",
    options: wellBeingOptions,
  },
  {
    kind: "select",
    name: "abdominalPainScore",
    label: "Dor abdominal no dia anterior",
    placeholder: "Selecione a dor abdominal",
    options: abdominalPainOptions,
  },
  {
    kind: "integer",
    name: "liquidStoolsPerDay",
    label: "Evacuações líquidas no dia anterior",
    min: 0,
    step: 1,
  },
  {
    kind: "select",
    name: "abdominalMassScore",
    label: "Massa abdominal",
    placeholder: "Selecione a massa abdominal",
    options: abdominalMassOptions,
  },
  { kind: "checkbox", name: "hasArthralgia", label: "Artralgia" },
  { kind: "checkbox", name: "hasUveitis", label: "Uveíte" },
  { kind: "checkbox", name: "hasErythemaNodosum", label: "Eritema nodoso" },
  { kind: "checkbox", name: "hasAphthousUlcers", label: "Úlceras aftosas" },
  { kind: "checkbox", name: "hasPyodermaGangrenosum", label: "Pioderma gangrenoso" },
  { kind: "checkbox", name: "hasAnalFissure", label: "Fissura anal" },
  { kind: "checkbox", name: "hasNewFistula", label: "Nova fístula" },
  { kind: "checkbox", name: "hasAbscess", label: "Abscesso" },
];

export function buildHarveyBradshawInput(form: SimpleFormState): HarveyBradshawInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, harveyBradshawFields, harveyBradshawInputSchema, {
    numericSelects: ["wellBeingScore", "abdominalPainScore", "abdominalMassScore"],
  });
}
