import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  bisapInputSchema,
  type BisapInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/acute-pancreatitis-risk/modes/bisap-mortalidade-de-pancreatite/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "bunMgDl",
    label: "Maior BUN nas primeiras 24 h",
    helper:
      "Informe BUN (nitrogênio ureico), não ureia total; pontua somente quando BUN >25 mg/dL.",
    placeholder: "18",
    min: 0,
    max: 250,
    step: 0.1,
    unit: "mg/dL",
  },
  {
    kind: "yes-no",
    name: "alteredMentalStatus",
    label: "Desorientação ou alteração mental mais grave?",
    helper:
      "Definição operacional original: qualquer desorientação ou alteração mais grave do estado mental nas primeiras 24 horas.",
    placeholder: "Selecione",
  },
  {
    kind: "integer",
    name: "sirsCriteriaCount",
    label: "Critérios de SIRS presentes (0 a 4)",
    helper:
      "Nas primeiras 24 h, conte 1 por grupo na avaliação com maior contagem: temperatura <36 ou >38 °C; FC >90/min; FR >20/min ou PaCO2 <32 mmHg; leucócitos <4.000 ou >12.000/mm3 ou >10% de bastões. SIRS = 2 ou mais.",
    placeholder: "0",
    min: 0,
    max: 4,
    step: 1,
  },
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    placeholder: "55",
    min: 18,
    max: 120,
    unit: "anos",
  },
  {
    kind: "yes-no",
    name: "pleuralEffusion",
    label: "Derrame pleural em imagem",
    helper: "Considere qualquer derrame pleural identificado durante as primeiras 24 horas.",
    placeholder: "Selecione",
  },
];

export function buildInput(form: SimpleFormState): BisapInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, bisapInputSchema);
}
