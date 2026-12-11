import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  testosteroneInputSchema,
  type TestosteroneInput,
} from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/testosterona-livre-e-biodisponivel/schema";

export const testosteroneFields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "totalTestosteroneNmolL",
    label: "Testosterona total",
    unit: "nmol/L",
    min: 0.1,
    max: 200,
    step: 0.1,
    helper:
      "Use o resultado sérico do laudo; 1 ng/dL ≈ 0,0347 nmol/L. Não converta uma faixa de referência em valor de entrada.",
  },
  {
    kind: "number",
    name: "shbgNmolL",
    label: "SHBG",
    unit: "nmol/L",
    min: 1,
    max: 300,
    step: 0.1,
    helper: "Informe a SHBG medida no mesmo contexto da testosterona total.",
  },
  {
    kind: "number",
    name: "albuminGDl",
    label: "Albumina sérica",
    unit: "g/dL",
    min: 1,
    max: 7,
    step: 0.1,
    helper: "Use albumina medida; o cálculo não substitui o valor por um padrão de 4,3 g/dL.",
  },
];

export function buildTestosteroneInput(form: SimpleFormState): TestosteroneInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, testosteroneFields, testosteroneInputSchema);
}
