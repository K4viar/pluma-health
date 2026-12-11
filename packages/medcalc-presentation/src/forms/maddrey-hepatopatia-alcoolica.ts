import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  maddreyInputSchema,
  type MaddreyInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/alcoholic-hepatitis-risk/modes/maddrey-hepatopatia-alcoolica/schema";

export const maddreyFields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "patientPtSeconds",
    label: "TP do paciente",
    min: 0.1,
    max: 200,
    step: 0.1,
    unit: "s",
    helper: "Tempo de protrombina da amostra do paciente, em segundos.",
  },
  {
    kind: "number",
    name: "controlPtSeconds",
    label: "TP controle do laboratório",
    min: 0.1,
    max: 200,
    step: 0.1,
    unit: "s",
    helper: "Use o controle normal do mesmo laboratório e método; não substitua por INR.",
  },
  {
    kind: "number",
    name: "bilirubinMgDl",
    label: "Bilirrubina total",
    min: 0.1,
    max: 100,
    step: 0.1,
    unit: "mg/dL",
  },
];

export function buildMaddreyInput(form: SimpleFormState): MaddreyInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, maddreyFields, maddreyInputSchema);
}
