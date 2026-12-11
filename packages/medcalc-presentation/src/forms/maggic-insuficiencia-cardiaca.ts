import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  maggicInputSchema,
  type MaggicInput,
  type MaggicSex,
} from "@pluma/medcalc-core/apps/cardiovascular/heart-failure-risk/modes/maggic-insuficiencia-cardiaca/schema";

const maggicSexOptions: { value: MaggicSex; label: string }[] = [
  { value: "female", label: "Feminino" },
  { value: "male", label: "Masculino (+1)" },
];

const nyhaOptions = [
  { value: "1", label: "I" },
  { value: "2", label: "II" },
  { value: "3", label: "III" },
  { value: "4", label: "IV" },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    section: "Perfil clínico e função cardíaca",
    label: "Idade",
    placeholder: "75",
    min: 18,
    max: 120,
    unit: "anos",
  },
  {
    kind: "select",
    name: "sex",
    section: "Perfil clínico e função cardíaca",
    label: "Sexo (variável original)",
    placeholder: "Selecione...",
    options: maggicSexOptions,
  },
  {
    kind: "number",
    name: "ejectionFractionPercent",
    section: "Perfil clínico e função cardíaca",
    label: "Fração de ejeção",
    placeholder: "25",
    min: 1,
    max: 100,
    step: 1,
    unit: "%",
  },
  {
    kind: "number",
    name: "systolicBpMmHg",
    section: "Perfil clínico e função cardíaca",
    label: "Pressão arterial sistólica",
    placeholder: "105",
    min: 50,
    max: 260,
    step: 1,
    unit: "mmHg",
  },
  {
    kind: "number",
    name: "bmiKgM2",
    section: "Perfil clínico e função cardíaca",
    label: "IMC",
    placeholder: "22",
    min: 10,
    max: 80,
    step: 0.1,
    unit: "kg/m²",
  },
  {
    kind: "number",
    name: "creatinineMgDl",
    section: "Perfil clínico e função cardíaca",
    label: "Creatinina",
    placeholder: "1,8",
    min: 0.1,
    max: 20,
    step: 0.1,
    unit: "mg/dL",
  },
  {
    kind: "yes-no",
    name: "hasHeartFailureDurationAtLeast18Months",
    section: "Perfil clínico e função cardíaca",
    label: "Primeiro diagnóstico de IC há 18 meses ou mais",
  },
  {
    kind: "select",
    name: "nyhaClass",
    section: "Comorbidades e classe funcional",
    label: "NYHA atual",
    placeholder: "Selecione...",
    options: nyhaOptions,
  },
  {
    kind: "yes-no",
    name: "isCurrentSmoker",
    section: "Comorbidades e classe funcional",
    label: "Tabagismo atual",
  },
  {
    kind: "yes-no",
    name: "hasDiabetes",
    section: "Comorbidades e classe funcional",
    label: "Diabetes",
  },
  { kind: "yes-no", name: "hasCopd", section: "Comorbidades e classe funcional", label: "DPOC" },
  {
    kind: "yes-no",
    name: "isTakingBetaBlocker",
    section: "Terapia atual",
    label: "Em uso de betabloqueador",
    helper: "Considere o tratamento em uso na data desta avaliação.",
  },
  {
    kind: "yes-no",
    name: "isTakingAceiOrArb",
    section: "Terapia atual",
    label: "Em uso de IECA ou BRA no modelo original",
    helper:
      "Não marque ARNI automaticamente como IECA/BRA; o instrumento não foi derivado na era do ARNI.",
  },
];

export function buildInput(form: SimpleFormState): MaggicInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, maggicInputSchema, { numericSelects: ["nyhaClass"] });
}
