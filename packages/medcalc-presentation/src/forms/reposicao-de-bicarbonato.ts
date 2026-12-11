import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  bicarbonateReplacementInputSchema,
  type BicarbonateReplacementInput,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/reposicao-de-bicarbonato/schema";

export const bicarbonateReplacementFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "isAdult",
    label: "Paciente adulto?",
    helper: "Protocolos pediátricos usam coeficientes e alvos diferentes.",
  },
  {
    kind: "select",
    name: "clinicalContext",
    label: "Contexto clínico",
    options: [
      { value: "acute-bicarbonate-loss", label: "Perda aguda de bicarbonato" },
      { value: "other-severe-acute-acidemia", label: "Outra acidemia metabólica aguda grave" },
      { value: "aki-or-shock", label: "IRA, sepse ou choque" },
      { value: "diabetic-ketoacidosis", label: "Cetoacidose diabética" },
      { value: "isolated-hyperkalemia", label: "Hipercalemia isolada" },
      { value: "chronic-kidney-disease", label: "Doença renal crônica" },
      { value: "toxicology", label: "Indicação toxicológica" },
    ],
    helper: "Contextos com dose ou objetivo próprio não são calculados por esta fórmula.",
  },
  {
    kind: "number",
    name: "weightKg",
    label: "Peso corporal",
    unit: "kg",
    min: 20,
    max: 300,
    step: 0.1,
  },
  {
    kind: "number",
    name: "bloodPh",
    label: "pH sanguíneo",
    min: 6.5,
    max: 7.8,
    step: 0.01,
    helper: "Use o pH da mesma gasometria dos valores abaixo.",
  },
  {
    kind: "number",
    name: "paco2MmHg",
    label: "PaCO₂",
    unit: "mmHg",
    min: 5,
    max: 100,
    step: 0.1,
    helper: "O alvo parcial de HCO₃⁻ é calculado para pH 7,10 a partir da PaCO₂.",
  },
  {
    kind: "number",
    name: "currentBicarbonateMeqL",
    label: "HCO₃⁻ atual",
    unit: "mEq/L",
    min: 1,
    max: 40,
    step: 0.1,
    helper: "Use o bicarbonato calculado na mesma gasometria; não misture amostras.",
  },
];

export function buildBicarbonateReplacementInput(
  form: SimpleFormState,
): BicarbonateReplacementInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, bicarbonateReplacementFields, bicarbonateReplacementInputSchema);
}
