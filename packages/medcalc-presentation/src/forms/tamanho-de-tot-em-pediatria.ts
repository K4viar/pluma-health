import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  pediatricEtTubeInputSchema,
  type PediatricEtTubeInput,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/tamanho-de-tot-em-pediatria/schema";

export const pediatricEtTubeFields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "ageYears",
    label: "Idade cronológica",
    unit: "anos",
    min: 2,
    max: 12,
    step: 0.1,
    helper: "Informe anos decimais quando necessário (por exemplo, 2,5 para 2 anos e 6 meses).",
  },
];

export function buildPediatricEtTubeInput(form: SimpleFormState): PediatricEtTubeInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, pediatricEtTubeFields, pediatricEtTubeInputSchema);
}
