import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  lilleInputSchema,
  type LilleInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/alcoholic-hepatitis-risk/modes/modelo-de-risco-de-lille/schema";

export const lilleFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "assessmentDay",
    label: "Momento da reavaliação",
    placeholder: "Selecione D4 ou D7",
    options: [
      { value: "7", label: "D7 — modelo original" },
      { value: "4", label: "D4 — alternativa ACG 2024" },
    ],
    helper: "Conte a partir do início da corticoterapia, não da internação.",
  },
  { kind: "number", name: "ageYears", label: "Idade", min: 18, max: 100, step: 1, unit: "anos" },
  {
    kind: "number",
    name: "albuminGDl",
    label: "Albumina D0",
    min: 1,
    max: 7,
    step: 0.01,
    unit: "g/dL",
    helper: "Valor no início da corticoterapia.",
  },
  {
    kind: "number",
    name: "bilirubinDay0MgDl",
    label: "Bilirrubina total D0",
    min: 0.1,
    max: 45,
    step: 0.1,
    unit: "mg/dL",
    helper: "Valor no início da corticoterapia.",
  },
  {
    kind: "number",
    name: "bilirubinFollowUpMgDl",
    label: "Bilirrubina total na reavaliação",
    min: 0.1,
    max: 45,
    step: 0.1,
    unit: "mg/dL",
    helper: "Use o valor no D4 ou D7 selecionado acima.",
  },
  {
    kind: "number",
    name: "prothrombinTimeSeconds",
    label: "Tempo de protrombina D0",
    min: 0.1,
    max: 100,
    step: 0.1,
    unit: "s",
    helper: "Use TP em segundos; esta variante não aceita INR.",
  },
  {
    kind: "yes-no",
    name: "hasRenalInsufficiency",
    label: "Insuficiência renal no D0",
    placeholder: "Selecione",
    helper: "Sim se creatinina > 1,3 mg/dL (115 µmol/L) ou ClCr < 40 mL/min.",
  },
];

export function buildLilleInput(form: SimpleFormState): LilleInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, lilleFields, lilleInputSchema, {
    numericSelects: ["assessmentDay"],
  });
}
