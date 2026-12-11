import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  ironDeficitInputSchema,
  type IronDeficitInput,
} from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/deficit-de-ferro-corporal/schema";

export const INITIAL_IRON_DEFICIT_FORM_STATE: Record<keyof IronDeficitInput, string> = {
  weightKg: "",
  currentHemoglobinGdl: "",
  targetHemoglobinGdl: "",
  ironStoresMg: "",
};

export const ironDeficitFields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "weightKg",
    label: "Peso corporal de referência",
    unit: "kg",
    min: 1,
    max: 500,
    helper:
      "Use o peso definido pela bula/protocolo; na gestação, o PCDT/MS orienta peso pré-gestacional.",
  },
  {
    kind: "number",
    name: "currentHemoglobinGdl",
    label: "Hemoglobina atual",
    unit: "g/dL",
    min: 0,
    max: 25,
    step: 0.1,
    helper: "Resultado laboratorial atual, em g/dL.",
  },
  {
    kind: "number",
    name: "targetHemoglobinGdl",
    label: "Hemoglobina alvo",
    unit: "g/dL",
    min: 0,
    max: 25,
    step: 0.1,
    helper: "Definida por sexo, idade, gestação e condição clínica; não é fixada automaticamente.",
  },
  {
    kind: "number",
    name: "ironStoresMg",
    label: "Ferro para reposição das reservas",
    unit: "mg",
    min: 0,
    max: 2000,
    helper:
      "Valor definido pelo protocolo/produto (p.ex., 500 mg em muitos adultos); não é ferritina medida nem dose de uma infusão.",
  },
];

export function buildIronDeficitInput(form: SimpleFormState): IronDeficitInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, ironDeficitFields, ironDeficitInputSchema);
}
