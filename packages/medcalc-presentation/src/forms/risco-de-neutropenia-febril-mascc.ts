import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  masccInputSchema,
  type MasccInput,
} from "@pluma/medcalc-core/apps/oncology-hematology/risco-de-neutropenia-febril-mascc/schema";

const burdenOptions = [
  { value: "none-or-mild", label: "Sem sintomas ou sintomas leves" },
  { value: "moderate", label: "Sintomas moderados" },
  { value: "severe", label: "Sintomas graves ou moribundo" },
];

export const masccFields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    unit: "anos",
    min: 18,
    max: 120,
    helper: "Aplicação adulta; idade <60 anos acrescenta 2 pontos.",
  },
  {
    kind: "select",
    name: "burdenOfIllness",
    label: "Carga da neutropenia febril",
    placeholder: "Selecione...",
    options: burdenOptions,
    helper:
      "Escolha uma única categoria pelo estado clínico geral causado pelo episódio; as categorias não são cumulativas.",
  },
  {
    kind: "yes-no",
    name: "hasNoHypotension",
    label: "Sem hipotensão (PAS >90 mmHg)",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "hasNoCopd",
    label: "Sem DPOC",
    placeholder: "Selecione...",
    helper:
      "Marque “Sim” somente quando não houver diagnóstico ou história de DPOC, mesmo que clinicamente estável.",
  },
  {
    kind: "yes-no",
    name: "hasSolidTumorOrNoPriorFungalInfection",
    label: "Tumor sólido ou neoplasia hematológica sem infecção fúngica prévia",
    placeholder: "Selecione...",
    helper: "Infecção fúngica prévia inclui infecção documentada ou tratada empiricamente.",
  },
  {
    kind: "yes-no",
    name: "hasNoDehydration",
    label: "Sem desidratação que requeira fluidos IV",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "isOutpatientAtFeverOnset",
    label: "Ambulatorial no início da febre",
    placeholder: "Selecione...",
    helper: "Informe o status no início do episódio, não apenas no momento da reavaliação.",
  },
];

export function buildMasccInput(form: SimpleFormState): MasccInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, masccFields, masccInputSchema);
}
