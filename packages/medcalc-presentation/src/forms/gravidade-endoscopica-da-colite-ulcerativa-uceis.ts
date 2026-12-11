import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  uceisInputSchema,
  type UceisInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/gravidade-endoscopica-da-colite-ulcerativa-uceis/schema";

const vascularPatternOptions = [
  {
    value: "normal",
    label: "Normal — capilares definidos ou apenas margens borradas/perdidas em áreas",
  },
  { value: "patchy-obliteration", label: "Obliteração em áreas do padrão vascular" },
  { value: "obliterated", label: "Obliteração completa do padrão vascular" },
];

const bleedingOptions = [
  { value: "none", label: "Nenhum — sem sangue visível" },
  {
    value: "mucosal",
    label:
      "Mucoso — pontos/faixas de sangue coagulado à frente do endoscópio, removíveis por lavagem",
  },
  {
    value: "luminal-mild",
    label: "Luminal leve — pequena quantidade de sangue líquido livre no lúmen",
  },
  {
    value: "luminal-moderate-severe",
    label:
      "Luminal moderado/intenso — sangue franco à frente do endoscópio, sangramento ativo após lavagem ou sangramento visível da mucosa hemorrágica",
  },
];

const erosionsUlcersOptions = [
  { value: "none", label: "Nenhuma — mucosa sem erosões ou úlceras visíveis" },
  { value: "erosions", label: "Erosões — defeitos ≤5 mm, brancos/amarelos e com borda plana" },
  {
    value: "superficial-ulcer",
    label: "Úlcera superficial — defeito >5 mm, discreto, coberto por fibrina e ainda superficial",
  },
  {
    value: "deep-ulcer",
    label: "Úlcera profunda — defeito escavado mais profundo, com borda discretamente elevada",
  },
];

export const INITIAL_UCEIS_FORM_STATE: Record<keyof UceisInput, string> = {
  vascularPattern: "",
  bleeding: "",
  erosionsUlcers: "",
};

export const uceisFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "vascularPattern",
    label: "Padrão vascular",
    helper: "Use a mesma área mais gravemente afetada escolhida para os três descritores.",
    placeholder: "Selecione o padrão vascular",
    options: vascularPatternOptions,
  },
  {
    kind: "select",
    name: "bleeding",
    label: "Sangramento",
    helper:
      "Considere lavabilidade, sangue à frente do endoscópio e sangramento ativo após lavagem.",
    placeholder: "Selecione o sangramento",
    options: bleedingOptions,
  },
  {
    kind: "select",
    name: "erosionsUlcers",
    label: "Erosões/úlceras",
    helper: "Diferencie por tamanho, cobertura por fibrina e profundidade do defeito mucoso.",
    placeholder: "Selecione erosões/úlceras",
    options: erosionsUlcersOptions,
  },
];

export function buildUceisInput(form: SimpleFormState): UceisInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, uceisFields, uceisInputSchema);
}
