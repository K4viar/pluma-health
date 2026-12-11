import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  meldInputSchema,
  type MeldInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/meld-meld-na-cirrose/schema";

export const meldFields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    placeholder: "58",
    helper: "Informe a idade em anos completos, de 12 a 120.",
    label: "Idade",
    min: 12,
    max: 120,
    step: 1,
    unit: "anos",
  },
  {
    kind: "yes-no",
    name: "registeredBeforeAge18",
    label: "Inscrição na lista ocorreu antes dos 18 anos",
    placeholder: "Selecione",
    helper: "Define a equação adolescente mesmo quando o candidato já completou 18 anos.",
  },
  {
    kind: "select",
    name: "sex",
    label: "Sexo registrado para a equação adulta",
    placeholder: "Selecione",
    helper:
      "Obrigatório quando a inscrição ocorreu aos 18 anos ou mais; não entra na equação adolescente.",
    options: [
      { value: "female", label: "Feminino" },
      { value: "male", label: "Masculino" },
    ],
  },
  {
    kind: "number",
    name: "creatinineMgDl",
    placeholder: "1,4",
    helper: "Informe o valor medido, entre 0,1 e 20 mg/dL.",
    label: "Creatinina",
    min: 0.1,
    max: 20,
    step: 0.1,
    unit: "mg/dL",
  },
  {
    kind: "number",
    name: "bilirubinMgDl",
    placeholder: "3,2",
    helper: "Informe o valor medido, entre 0,1 e 80 mg/dL.",
    label: "Bilirrubina total",
    min: 0.1,
    max: 80,
    step: 0.1,
    unit: "mg/dL",
  },
  {
    kind: "number",
    name: "inr",
    placeholder: "1,7",
    helper: "Valor sem unidade, entre 0,1 e 15.",
    label: "INR",
    min: 0.1,
    max: 15,
    step: 0.1,
  },
  {
    kind: "number",
    name: "sodiumMmolL",
    placeholder: "132",
    helper: "Informe o valor medido, entre 100 e 180 mmol/L.",
    label: "Sódio",
    min: 100,
    max: 180,
    step: 1,
    unit: "mmol/L",
  },
  {
    kind: "number",
    name: "albuminGdl",
    placeholder: "2,8",
    helper: "Informe o valor medido, entre 0,1 e 8 g/dL.",
    label: "Albumina",
    min: 0.1,
    max: 8,
    step: 0.1,
    unit: "g/dL",
  },
  {
    kind: "yes-no",
    name: "hasDialysisAtLeastTwiceOrCvvhd24Hours",
    label: "Diálise ≥2 vezes ou CVVHD ≥24h nos 7 dias antes da coleta da creatinina",
    placeholder: "Selecione",
  },
];

export function buildMeldInput(form: SimpleFormState): MeldInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, meldFields, meldInputSchema, {
    optionalFields: ["sex"],
    mapInput: ({ sex, ...required }) => ({ ...required, ...(sex === undefined ? {} : { sex }) }),
  });
}
