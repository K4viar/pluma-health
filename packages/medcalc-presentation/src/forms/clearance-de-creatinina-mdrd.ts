import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  mdrdInputSchema,
  type MdrdInput,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-mdrd/schema";

export const fields: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageYears", label: "Idade", unit: "anos", min: 18, max: 120 },
  {
    kind: "number",
    name: "serumCreatinineMgDl",
    label: "Creatinina sérica",
    helper:
      "Informe mg/dL de ensaio calibrado ao padrão IDMS; uso restrito a comparação histórica.",
    unit: "mg/dL",
    min: 0.1,
    max: 20,
    step: 0.1,
  },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    placeholder: "Selecione o sexo",
    options: [
      { value: "female", label: "Feminino" },
      { value: "male", label: "Masculino" },
    ],
  },
  {
    kind: "yes-no",
    name: "isPregnant",
    label: "Gestação em curso?",
    helper: "As equações de eTFG não são válidas durante a gestação.",
  },
  {
    kind: "yes-no",
    name: "hasUnstableCreatinine",
    label: "Creatinina em mudança rápida ou suspeita de AKI?",
    helper: "A MDRD pressupõe estado estável.",
  },
  {
    kind: "yes-no",
    name: "isHistoricalReportComparison",
    label: "Finalidade exclusiva é comparar um relatório histórico MDRD?",
    helper: "A MDRD não é a equação recomendada para avaliação clínica atual.",
  },
];

export function buildInput(form: SimpleFormState): MdrdInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, mdrdInputSchema);
}
