import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  vancomycinAdjustmentInputSchema,
  type VancomycinAdjustmentInput,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/ajuste-posologico-da-vancomicina/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    min: 18,
    max: 120,
    unit: "anos",
  },
  {
    kind: "number",
    name: "currentDailyDoseMg",
    label: "Dose diária atual",
    min: 1,
    max: 10_000,
    step: 50,
    unit: "mg/dia",
  },
  {
    kind: "number",
    name: "currentAuc24",
    label: "AUC24 atual",
    helper: "Use apenas AUC24 medida/estimada por método institucional confiável.",
    min: 100,
    max: 1_500,
    step: 1,
    unit: "mg·h/L",
  },
  {
    kind: "number",
    name: "targetAuc24",
    label: "AUC24 alvo",
    placeholder: "500",
    helper: "A diretriz de 2020 usa 400-600 mg·h/L para MRSA grave, assumindo MIC 1 mg/L.",
    min: 400,
    max: 600,
    step: 1,
    unit: "mg·h/L",
  },
  {
    kind: "select",
    name: "infectionScope",
    label: "Contexto da infecção",
    placeholder: "Selecione o contexto",
    options: [
      { value: "serious-mrsa", label: "MRSA grave ou invasiva" },
      { value: "other-mrsa-local-protocol", label: "Outro MRSA coberto por protocolo local" },
    ],
    helper: "A evidência internacional do alvo 400-600 é centrada em infecção grave por MRSA.",
  },
  {
    kind: "yes-no",
    name: "acceptsMicOneMgLAssumption",
    label: "O alvo será interpretado assumindo MIC de 1 mg/L?",
  },
  {
    kind: "yes-no",
    name: "hasReliableCurrentAuc",
    label: "A AUC24 atual foi obtida por método farmacocinético confiável para o regime atual?",
  },
  {
    kind: "yes-no",
    name: "hasStablePharmacokinetics",
    label: "Função renal, regime e farmacocinética permaneceram estáveis desde a AUC atual?",
  },
  {
    kind: "yes-no",
    name: "isPregnant",
    label: "Gestação em curso?",
  },
  {
    kind: "yes-no",
    name: "isReceivingKidneyReplacementTherapy",
    label: "Em diálise ou outra terapia renal substitutiva?",
  },
];

export function buildInput(form: SimpleFormState): VancomycinAdjustmentInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, vancomycinAdjustmentInputSchema);
}
