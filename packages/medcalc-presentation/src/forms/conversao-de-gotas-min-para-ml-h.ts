import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  dropsConversionInputSchema,
  dropsConversionModeSchema,
  type DropsConversionInput,
  type DropsConversionMode,
} from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-de-gotas-min-para-ml-h/schema";

const dropsPerMinuteField: SimpleCalculatorField = {
  kind: "number",
  name: "dropsPerMinute",
  label: "Gotejamento",
  unit: "gotas/min",
  min: 0,
  max: 1000,
};

const mlPerHourField: SimpleCalculatorField = {
  kind: "number",
  name: "mlPerHour",
  label: "Velocidade da bomba",
  unit: "mL/h",
  min: 0,
  max: 60000,
};

const dropFactorField: SimpleCalculatorField = {
  kind: "integer",
  name: "dropFactorGttPerMl",
  label: "Fator do equipo",
  unit: "gotas/mL",
  min: 1,
  max: 200,
  step: 1,
  helper:
    "Use o fator inteiro impresso no equipo. Fatores usuais incluem 10, 12, 15, 20 e 60 gotas/mL.",
};

export const conversionDirectionItems = [
  { value: "drops-to-rate", label: "Gotas/min para mL/h" },
  { value: "rate-to-drops", label: "mL/h para gotas/min" },
] as const;

export function getConversionFields(mode: DropsConversionMode): SimpleCalculatorField[] {
  return [mode === "drops-to-rate" ? dropsPerMinuteField : mlPerHourField, dropFactorField];
}

export function buildConversionInput(form: SimpleFormState): DropsConversionInput | null {
  return parseInput(form).input;
}

const directionSchema = Schema.Struct({ mode: dropsConversionModeSchema });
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
  return parseSchemaForm(form, getConversionFields(mode), dropsConversionInputSchema, {
    context: { mode, ...(mode === "drops-to-rate" ? { mlPerHour: 0 } : { dropsPerMinute: 0 }) },
  });
}
