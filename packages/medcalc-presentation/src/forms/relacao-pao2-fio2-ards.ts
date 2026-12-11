import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";
import { ardsAltitudeFields, ardsAltitudeFormOptions } from "./ardsAltitude";

import {
  pao2Fio2InputSchema,
  type Pao2Fio2Input,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/relacao-pao2-fio2-ards/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "isAdult",
    label: "Paciente adulto",
    helper: "Esta implementação não aplica definições pediátricas.",
  },
  {
    kind: "number",
    name: "pao2MmHg",
    label: "PaO2",
    placeholder: "80",
    min: 1,
    max: 800,
    step: 1,
    unit: "mmHg",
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

export function buildInput(form: SimpleFormState): Pao2Fio2Input | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, pao2Fio2InputSchema, ardsAltitudeFormOptions);
}
