import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  corticosteroidConversionInputSchema,
  type CorticosteroidConversionInput,
} from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-corticoides/schema";

const corticosteroidOptions = [
  { value: "hydrocortisone", label: "Hidrocortisona" },
  { value: "prednisone", label: "Prednisona" },
  { value: "prednisolone", label: "Prednisolona" },
  { value: "methylprednisolone", label: "Metilprednisolona" },
  { value: "dexamethasone", label: "Dexametasona" },
  { value: "betamethasone", label: "Betametasona" },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "fromSteroid",
    label: "Corticoide de origem",
    clearFieldsOnChange: ["doseMg"],
    placeholder: "Selecione a origem",
    helper:
      "Tabela sistêmica oral/IV; confirme a molécula e a formulação antes de comparar. Ao trocar a origem, informe novamente a dose desse medicamento.",
    options: corticosteroidOptions,
  },
  {
    kind: "select",
    name: "toSteroid",
    label: "Corticoide de destino",
    placeholder: "Selecione o destino",
    options: corticosteroidOptions,
  },
  {
    kind: "number",
    name: "doseMg",
    label: "Dose sistêmica de origem",
    helper: "Não use formulações IM, intra-articulares, epidurais, inaladas ou tópicas.",
    unit: "mg",
    min: 0.01,
    step: 0.1,
  },
];

export function buildInput(form: SimpleFormState): CorticosteroidConversionInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, corticosteroidConversionInputSchema);
}
