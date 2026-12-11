import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  cageInputSchema,
  type CageInput,
} from "@pluma/medcalc-core/apps/habits-screening-prevention/cage/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "cutDown",
    label: "Alguma vez você já sentiu que deveria diminuir a quantidade de bebida que consome?",
  },
  {
    kind: "yes-no",
    name: "annoyed",
    label: "Alguém já comentou sobre seu jeito de beber e isso aborreceu você?",
  },
  {
    kind: "yes-no",
    name: "guilty",
    label: "Já se sentiu culpado ou mal por causa do seu consumo de álcool?",
  },
  {
    kind: "yes-no",
    name: "eyeOpener",
    label: "Já houve uma manhã em que precisou beber para se sentir melhor ou superar uma ressaca?",
  },
];

export function buildInput(form: SimpleFormState): CageInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, cageInputSchema);
}
