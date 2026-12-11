import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  opioidConversionInputSchema,
  opioidIdSchema,
  type OpioidConversionInput,
} from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-opioides/schema";

const selector = {
  kind: "select",
  name: "fromOpioid",
  label: "Opioide",
  placeholder: "Selecione o opioide",
  helper:
    "Use a formulação usual em mg/dia; para fentanil transdérmico, informe a taxa em mcg/h. Ao trocar o opioide, informe novamente a dose na unidade indicada.",
  clearFieldsOnChange: ["dailyDose"],
  options: opioidIdSchema.literals.map((value) => ({ value, label: value })),
} satisfies SimpleCalculatorField;

const dose = {
  kind: "number",
  name: "dailyDose",
  label: "Dose diária ou taxa do adesivo",
  helper:
    "Não use vias parenterais, neuraxiais, bucal/nasal ou formulações de depósito sem fator específico.",
  min: 0.01,
  max: 100000,
  step: 0.1,
} satisfies SimpleCalculatorField;

export const opioidFormFields: SimpleCalculatorField[] = [selector, dose];

const inputChoicesSchema = Schema.Struct({
  properties: Schema.Struct({
    fromOpioid: Schema.Struct({
      oneOf: Schema.Array(
        Schema.Struct({
          const: opioidIdSchema,
          title: Schema.String,
          "x-medcalc-display": Schema.Struct({
            unit: Schema.String.check(Schema.isMinCodePoints(1)),
          }),
        }),
      ),
    }),
  }),
});

export function opioidFieldsFromSchema(inputSchema: unknown) {
  const schema = Schema.decodeUnknownSync(inputChoicesSchema)(inputSchema);
  const choices = schema.properties.fromOpioid.oneOf;
  const units = Object.fromEntries(
    choices.map((choice) => [choice.const, choice["x-medcalc-display"].unit]),
  );
  if (
    choices.length !== opioidIdSchema.literals.length ||
    !opioidIdSchema.literals.every((id) => units[id])
  ) {
    throw new Error("Tabela de opioides incompleta no núcleo clínico.");
  }
  return [
    {
      ...selector,
      options: choices.map((choice) => ({ value: choice.const, label: choice.title })),
    },
    { ...dose, unitBy: { field: selector.name, values: units } },
  ] satisfies SimpleCalculatorField[];
}

export function buildInput(form: SimpleFormState): OpioidConversionInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, opioidFormFields, opioidConversionInputSchema);
}
