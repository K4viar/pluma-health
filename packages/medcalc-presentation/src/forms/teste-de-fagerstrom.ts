import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  fagerstromInputSchema,
  type FagerstromInput,
} from "@pluma/medcalc-core/apps/habits-screening-prevention/teste-de-fagerstrom/schema";

const timeOptions = [
  { value: "within5", label: "Até 5 minutos" },
  { value: "sixToThirty", label: "6-30 minutos" },
  { value: "thirtyOneToSixty", label: "31-60 minutos" },
  { value: "afterSixty", label: "Após 60 minutos" },
];

const cigarettesOptions = [
  { value: "tenOrLess", label: "10 ou menos" },
  { value: "elevenToTwenty", label: "11-20" },
  { value: "twentyOneToThirty", label: "21-30" },
  { value: "thirtyOneOrMore", label: "31 ou mais" },
];

const hardestOptions = [
  { value: "firstMorning", label: "O primeiro da manhã" },
  { value: "other", label: "Outros" },
];

export const fagerstromFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "timeToFirstCigarette",
    label: "Após acordar, tempo até o primeiro cigarro",
    placeholder: "Selecione...",
    options: timeOptions,
  },
  {
    kind: "yes-no",
    name: "hardToRefrain",
    label: "Dificuldade para não fumar em locais proibidos",
    booleanPolicy: "required-explicit",
  },
  {
    kind: "select",
    name: "hardestToGiveUp",
    label: "Qual o cigarro do dia que traz mais satisfação?",
    placeholder: "Selecione...",
    options: hardestOptions,
  },
  {
    kind: "select",
    name: "cigarettesPerDay",
    label: "Cigarros por dia",
    placeholder: "Selecione...",
    options: cigarettesOptions,
  },
  {
    kind: "yes-no",
    name: "smokesMoreMorning",
    label: "Fuma mais frequentemente pela manhã",
    booleanPolicy: "required-explicit",
  },
  {
    kind: "yes-no",
    name: "smokesWhenIll",
    label: "Fuma mesmo doente quando precisa ficar na cama a maior parte do tempo?",
    booleanPolicy: "required-explicit",
  },
];

export function buildFagerstromInput(form: SimpleFormState): FagerstromInput | null {
  return parseInput(form).input;
}

function toYesNo(value: unknown) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  return undefined;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fagerstromFields, fagerstromInputSchema, {
    mapInput: ({ hardToRefrain, smokesMoreMorning, smokesWhenIll, ...values }) => ({
      ...values,
      hardToRefrain: toYesNo(hardToRefrain),
      smokesMoreMorning: toYesNo(smokesMoreMorning),
      smokesWhenIll: toYesNo(smokesWhenIll),
    }),
  });
}
