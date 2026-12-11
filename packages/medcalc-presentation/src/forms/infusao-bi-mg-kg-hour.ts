import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  pediatricMgKgHourInfusionInputSchema,
  type PediatricMgKgHourInfusionInput,
} from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/infusao-bi-mg-kg-hour/schema";

export const weightField: SimpleCalculatorField = {
  kind: "number",
  name: "weightKg",
  label: "Peso para a dose",
  unit: "kg",
  min: 0.5,
  step: 0.1,
  helper: "Use o peso de dosagem definido na prescrição/protocolo.",
};

const drugAmountField: SimpleCalculatorField = {
  kind: "number",
  name: "drugAmountMg",
  label: "Quantidade do fármaco",
  unit: "mg",
  min: 0.001,
};

const finalVolumeField: SimpleCalculatorField = {
  kind: "number",
  name: "finalVolumeMl",
  label: "Volume final preparado",
  unit: "mL",
  min: 0.1,
  helper: "Inclua o volume final da preparação, não apenas o diluente adicionado.",
};

const doseField: SimpleCalculatorField = {
  kind: "number",
  name: "doseMgKgHour",
  label: "Dose ativa",
  unit: "mg/kg/h",
  min: 0.001,
  step: 0.01,
  helper: "Preencha para converter dose em mL/h.",
};

const rateField: SimpleCalculatorField = {
  kind: "number",
  name: "rateMlHour",
  label: "Velocidade ativa",
  unit: "mL/h",
  min: 0.001,
  step: 0.01,
  helper: "Preencha para converter mL/h em dose.",
};

export const pediatricInfusionDirectionItems = [
  { value: "dose-to-rate", label: "Dose para mL/h" },
  { value: "rate-to-dose", label: "mL/h para dose" },
] as const;

export function getPediatricInfusionFields(
  mode: PediatricMgKgHourInfusionInput["mode"],
): SimpleCalculatorField[] {
  return [
    weightField,
    drugAmountField,
    finalVolumeField,
    mode === "dose-to-rate" ? doseField : rateField,
  ];
}

export function buildPediatricMgKgHourInfusionInput(
  form: SimpleFormState,
): PediatricMgKgHourInfusionInput | null {
  return parseInput(form).input;
}

const directionSchema = Schema.Struct({ mode: pediatricMgKgHourInfusionInputSchema.fields.mode });
const directionFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "mode",
    label: "Direção da conversão",
    options: [...pediatricInfusionDirectionItems],
  },
];

export function parseInput(form: SimpleFormState) {
  const selection = parseSchemaForm(form, directionFields, directionSchema);
  if (!selection.input) return { ...selection, input: null };
  const { mode } = selection.input;
  return parseSchemaForm(
    form,
    getPediatricInfusionFields(mode),
    pediatricMgKgHourInfusionInputSchema,
    {
      context: { mode, ...(mode === "dose-to-rate" ? { rateMlHour: 0 } : { doseMgKgHour: 0 }) },
    },
  );
}
