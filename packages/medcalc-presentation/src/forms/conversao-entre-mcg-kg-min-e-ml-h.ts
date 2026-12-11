import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  infusionConversionInputSchema,
  type InfusionConversionInput,
} from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-entre-mcg-kg-min-e-ml-h/schema";

export const weightField: SimpleCalculatorField = {
  kind: "number",
  name: "weightKg",
  label: "Peso para a dose",
  unit: "kg",
  min: 1,
  helper: "Use o peso de dosagem definido na prescrição/protocolo.",
};

const drugAmountField: SimpleCalculatorField = {
  kind: "number",
  name: "drugAmountMg",
  label: "Quantidade do fármaco",
  unit: "mg",
  min: 0.001,
};

const diluentVolumeField: SimpleCalculatorField = {
  kind: "number",
  name: "diluentVolumeMl",
  label: "Volume final preparado",
  unit: "mL",
  min: 0.1,
  helper: "Inclua o volume final da preparação, não apenas o diluente adicionado.",
};

const doseField: SimpleCalculatorField = {
  kind: "number",
  name: "doseMcgKgMin",
  label: "Dose ativa",
  unit: "mcg/kg/min",
  min: 0.001,
  helper: "Preencha para converter dose em mL/h.",
};

const rateField: SimpleCalculatorField = {
  kind: "number",
  name: "rateMlH",
  label: "Velocidade ativa",
  unit: "mL/h",
  min: 0.001,
  helper: "Preencha para converter mL/h em dose.",
};

export const conversionDirectionItems = [
  { value: "dose-to-rate", label: "Dose para mL/h" },
  { value: "rate-to-dose", label: "mL/h para dose" },
] as const;

export function getConversionFields(
  mode: InfusionConversionInput["mode"],
): SimpleCalculatorField[] {
  return [
    weightField,
    drugAmountField,
    diluentVolumeField,
    mode === "dose-to-rate" ? doseField : rateField,
  ];
}

export function buildInput(form: SimpleFormState): InfusionConversionInput | null {
  return parseInput(form).input;
}

const directionSchema = Schema.Struct({ mode: infusionConversionInputSchema.fields.mode });
const directionFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "mode",
    label: "Direção da conversão",
    options: [...conversionDirectionItems],
  },
];

export function parseInput(form: SimpleFormState) {
  const selection = parseSchemaForm(form, directionFields, directionSchema);
  if (!selection.input) return { ...selection, input: null };
  const { mode } = selection.input;
  return parseSchemaForm(form, getConversionFields(mode), infusionConversionInputSchema, {
    context: { mode, ...(mode === "dose-to-rate" ? { rateMlH: 0 } : { doseMcgKgMin: 0 }) },
  });
}
