import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  abgInterpreterInputSchema,
  type AbgInterpreterInput,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/interpretador-de-gasometria-arterial/schema";

export const fields: SimpleCalculatorField[] = [
  { kind: "yes-no", name: "isAdult", label: "Paciente adulto?" },
  { kind: "yes-no", name: "isPregnant", label: "Gestação atual?" },
  { kind: "number", name: "ph", label: "pH", placeholder: "7,25", min: 6.8, max: 7.8, step: 0.01 },
  {
    kind: "number",
    name: "paco2MmHg",
    label: "PaCO2",
    placeholder: "26",
    min: 10,
    max: 120,
    step: 1,
    unit: "mmHg",
  },
  {
    kind: "number",
    name: "bicarbonateMeqL",
    label: "HCO3",
    placeholder: "12",
    min: 2,
    max: 60,
    step: 0.1,
    unit: "mEq/L",
    helper: "Use o HCO3 informado na mesma amostra arterial do pH e da PaCO2.",
  },
  {
    kind: "number",
    name: "sodiumMeqL",
    label: "Sódio",
    min: 100,
    max: 180,
    step: 1,
    unit: "mEq/L",
    helper: "Opcional; informe junto com o cloro para calcular o ânion gap.",
  },
  {
    kind: "number",
    name: "chlorideMeqL",
    label: "Cloro",
    min: 60,
    max: 140,
    step: 1,
    unit: "mEq/L",
    helper: "Opcional; informe junto com o sódio para calcular o ânion gap.",
  },
  {
    kind: "number",
    name: "albuminGdl",
    label: "Albumina",
    min: 1,
    max: 6,
    step: 0.1,
    unit: "g/dL",
    helper: "Opcional para corrigir o AG; exige sódio e cloro.",
  },
];

export function buildInput(form: SimpleFormState): AbgInterpreterInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, abgInterpreterInputSchema, {
    optionalFields: ["sodiumMeqL", "chlorideMeqL", "albuminGdl"],
  });
}
