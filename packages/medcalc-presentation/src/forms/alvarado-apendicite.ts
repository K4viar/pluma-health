import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  alvaradoInputSchema,
  type AlvaradoInput,
} from "@pluma/medcalc-core/apps/emergency-trauma/acute-appendicitis-risk/modes/alvarado-apendicite/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "migrationToRightLowerQuadrant",
    label: "Dor migrou para fossa ilíaca direita",
  },
  { kind: "yes-no", name: "anorexia", label: "Anorexia" },
  { kind: "yes-no", name: "nauseaOrVomiting", label: "Náuseas ou vômitos" },
  {
    kind: "yes-no",
    name: "rightLowerQuadrantTenderness",
    label: "Dor à palpação em fossa ilíaca direita",
  },
  { kind: "yes-no", name: "reboundPain", label: "Descompressão dolorosa" },
  {
    kind: "number",
    name: "temperatureC",
    label: "Temperatura oral",
    placeholder: "37,0",
    unit: "°C",
    min: 25,
    max: 45,
    step: 0.1,
  },
  {
    kind: "number",
    name: "wbc",
    label: "Leucócitos",
    placeholder: "8,0",
    unit: "×10⁹/L",
    min: 0,
    step: 0.1,
  },
  { kind: "yes-no", name: "leftShiftOrNeutrophilia", label: "Desvio à esquerda ou neutrofilia" },
];

export function buildInput(form: SimpleFormState): AlvaradoInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, alvaradoInputSchema);
}
