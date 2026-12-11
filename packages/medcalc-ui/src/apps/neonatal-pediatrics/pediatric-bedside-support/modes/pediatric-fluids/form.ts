import type { SimpleCalculatorField, SimpleFormState } from "@pluma/medcalc-presentation";
import { parseSchemaForm } from "@pluma/medcalc-presentation";

import {
  pediatricFluidsInputSchema,
  type PediatricFluidsInput,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/pediatric-fluids/schema";

export type PediatricFluidsFormInput = {
  ageMonths: string;
  weightKg: string;
  bolusMlPerKg: string;
  bolusIndicated: "" | "yes" | "no";
  dehydrationPercent: string;
  highRiskContext: "" | "yes" | "no";
} & SimpleFormState;

const pediatricFluidsFields: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageMonths", label: "Idade cronológica" },
  { kind: "number", name: "weightKg", label: "Peso de cálculo" },
  { kind: "yes-no", name: "bolusIndicated", label: "Indicação de bolus/ressuscitação" },
  { kind: "number", name: "dehydrationPercent", label: "Perda de peso estimada por desidratação" },
  { kind: "yes-no", name: "highRiskContext", label: "Risco de restrição de fluidos" },
];

export function parsePediatricFluidsForm(input: PediatricFluidsFormInput) {
  const fields: SimpleCalculatorField[] =
    input.bolusIndicated === "yes"
      ? [
          ...pediatricFluidsFields,
          { kind: "number", name: "bolusMlPerKg", label: "Alíquota de bolus" },
        ]
      : pediatricFluidsFields;
  return parseSchemaForm(input, fields, pediatricFluidsInputSchema, {
    optionalFields: ["dehydrationPercent"],
  });
}

export function buildPediatricFluidsInput(
  input: PediatricFluidsFormInput,
): PediatricFluidsInput | null {
  return parsePediatricFluidsForm(input).input;
}
