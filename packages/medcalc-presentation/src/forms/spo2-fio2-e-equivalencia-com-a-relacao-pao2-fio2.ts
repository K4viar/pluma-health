import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";
import { ardsAltitudeFields, ardsAltitudeFormOptions } from "./ardsAltitude";

import {
  spo2Fio2InputSchema,
  type Spo2Fio2Input,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "isAdult",
    label: "Paciente adulto",
    helper: "Esta implementação não aplica definições pediátricas.",
  },
  {
    kind: "number",
    name: "spo2Percent",
    label: "SpO2",
    placeholder: "94",
    min: 50,
    max: 97,
    step: 0.1,
    unit: "%",
  },
  {
    kind: "number",
    name: "fio2",
    label: "FiO2",
    placeholder: "0,40",
    helper: "Aceita fração (0,40) ou porcentagem (40).",
    min: 0.21,
    max: 100,
    step: 0.01,
  },
  {
    kind: "yes-no",
    name: "isIntubatedWithPeepAtLeast5",
    label: "Intubado com PEEP >=5 cmH2O",
    helper: "A Definição Global restringe as categorias formais de gravidade a este cenário.",
  },
  ...ardsAltitudeFields,
];

export function buildInput(form: SimpleFormState): Spo2Fio2Input | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, spo2Fio2InputSchema, ardsAltitudeFormOptions);
}
