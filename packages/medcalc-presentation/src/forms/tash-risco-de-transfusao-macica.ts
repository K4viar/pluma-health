import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  tashInputSchema,
  type TashInput,
  type TashSex,
  type TashFractureSeverity,
} from "@pluma/medcalc-core/apps/emergency-trauma/tash-risco-de-transfusao-macica/schema";

const tashSexOptions: { value: TashSex; label: string }[] = [
  { value: "female", label: "Feminino (0)" },
  { value: "male", label: "Masculino (+1)" },
];

const tashFractureSeverityOptions: { value: TashFractureSeverity; label: string }[] = [
  { value: "none", label: "Nenhum dos critérios de fratura (0)" },
  { value: "openOrDislocatedFemur", label: "Fratura de fêmur aberta ou luxada (+3)" },
  {
    value: "unstablePelvic",
    label:
      "Fratura pélvica clinicamente instável (+6; selecionar também se ambos estiverem presentes)",
  },
];

export const fields: SimpleCalculatorField[] = [
  { kind: "select", name: "sex", label: "Sexo", placeholder: "Feminino", options: tashSexOptions },
  {
    kind: "number",
    name: "systolicBpMmHg",
    label: "Pressão arterial sistólica",
    helper: "Valor da admissão, idealmente antes de grandes volumes de fluidos ou hemoderivados.",
    placeholder: "120",
    min: 30,
    max: 260,
    step: 1,
    unit: "mmHg",
  },
  {
    kind: "number",
    name: "hemoglobinGdl",
    label: "Hemoglobina",
    helper: "Amostra da admissão; a hemodiluição posterior pode alterar a interpretação.",
    placeholder: "12",
    min: 1,
    max: 25,
    step: 0.1,
    unit: "g/dL",
  },
  { kind: "yes-no", name: "hasPositiveFast", label: "FAST positivo para líquido intra-abdominal" },
  {
    kind: "select",
    name: "fractureSeverity",
    label: "Critério de fratura do TASH",
    placeholder: "Selecione o achado mais grave",
    helper:
      "A fonte original pontua fratura de fêmur aberta/luxada (+3) ou pelve clinicamente instável (+6); se ambas estiverem presentes, selecione pelve instável.",
    options: tashFractureSeverityOptions,
  },
  {
    kind: "number",
    name: "heartRateBpm",
    label: "Frequência cardíaca",
    helper: "Valor da admissão, antes da ressuscitação quando possível.",
    placeholder: "80",
    min: 20,
    max: 260,
    step: 1,
    unit: "bpm",
  },
  {
    kind: "number",
    name: "baseExcessMmolL",
    allowNegative: true,
    label: "Base excess",
    helper:
      "Gasometria da admissão; informe o excesso de base com sinal (déficit = valor negativo).",
    placeholder: "-8",
    min: -40,
    max: 20,
    step: 0.1,
    unit: "mmol/L",
  },
];

export function buildInput(form: SimpleFormState): TashInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, tashInputSchema);
}
