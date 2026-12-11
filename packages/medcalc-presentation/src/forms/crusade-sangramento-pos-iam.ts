import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  crusadeInputSchema,
  type CrusadeInput,
} from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/crusade-sangramento-pos-iam/schema";

export const crusadeFields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "hematocritPercent",
    label: "Hematócrito basal",
    unit: "%",
    min: 10,
    max: 70,
    step: 0.1,
  },
  {
    kind: "number",
    name: "creatinineClearanceMlMin",
    label: "Clearance de creatinina",
    unit: "mL/min",
    min: 0,
    max: 250,
    step: 1,
    helper:
      "Use clearance estimado por Cockcroft–Gault em mL/min; não substitua por eGFR indexado em mL/min/1,73 m².",
  },
  {
    kind: "number",
    name: "heartRateBpm",
    label: "Frequência cardíaca",
    unit: "bpm",
    min: 20,
    max: 250,
    step: 1,
  },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    placeholder: "Selecione o sexo",
    options: [
      { value: "male", label: "Masculino" },
      { value: "female", label: "Feminino" },
    ],
  },
  {
    kind: "number",
    name: "systolicBpMmHg",
    label: "Pressão sistólica",
    unit: "mmHg",
    min: 40,
    max: 300,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "hasChfSignsAtPresentation",
    label: "Sinais de insuficiência cardíaca na apresentação",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "hasPriorVascularDisease",
    label: "Doença vascular prévia",
    placeholder: "Selecione",
    helper: "AVC prévio ou doença arterial periférica.",
  },
  { kind: "yes-no", name: "hasDiabetes", label: "Diabetes mellitus", placeholder: "Selecione" },
];

export function buildCrusadeInput(form: SimpleFormState): CrusadeInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, crusadeFields, crusadeInputSchema);
}
