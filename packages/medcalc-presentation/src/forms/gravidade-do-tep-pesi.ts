import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  pesiInputSchema,
  type PesiInput,
} from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/gravidade-do-tep-pesi/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    placeholder: "60",
    min: 18,
    max: 120,
    unit: "anos",
  },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    placeholder: "Feminino",
    options: [
      { value: "female", label: "Feminino" },
      { value: "male", label: "Masculino" },
    ],
  },
  { kind: "yes-no", name: "cancer", label: "História de câncer" },
  { kind: "yes-no", name: "heartFailure", label: "História de insuficiência cardíaca" },
  { kind: "yes-no", name: "chronicLungDisease", label: "História de doença pulmonar crônica" },
  {
    kind: "number",
    name: "heartRate",
    label: "Frequência cardíaca",
    placeholder: "90",
    min: 20,
    max: 260,
    unit: "bpm",
  },
  {
    kind: "number",
    name: "systolicBp",
    label: "PAS",
    placeholder: "120",
    min: 40,
    max: 300,
    unit: "mmHg",
  },
  {
    kind: "number",
    name: "respiratoryRate",
    label: "Frequência respiratória",
    placeholder: "18",
    min: 4,
    max: 80,
    unit: "irpm",
  },
  {
    kind: "number",
    name: "temperatureC",
    label: "Temperatura",
    placeholder: "36,8",
    min: 25,
    max: 45,
    step: 0.1,
    unit: "°C",
  },
  { kind: "yes-no", name: "alteredMentalStatus", label: "Estado mental alterado" },
  {
    kind: "number",
    name: "oxygenSaturationPercent",
    label: "SpO2",
    placeholder: "96",
    min: 30,
    max: 100,
    step: 0.1,
    unit: "%",
  },
];

export function buildInput(form: SimpleFormState): PesiInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, pesiInputSchema);
}
