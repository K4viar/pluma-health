import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  das28CrpInputSchema,
  type Das28CrpInput,
} from "@pluma/medcalc-core/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-pcr-artrite-reumatoide/schema";

export const INITIAL_DAS28_CRP_FORM_STATE: Record<keyof Das28CrpInput, string> = {
  tenderJointCount28: "",
  swollenJointCount28: "",
  crpMgL: "",
  patientGlobalMm: "",
};

export const das28CrpFields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "tenderJointCount28",
    label: "Articulações dolorosas",
    min: 0,
    max: 28,
    step: 1,
  },
  {
    kind: "integer",
    name: "swollenJointCount28",
    label: "Articulações edemaciadas",
    min: 0,
    max: 28,
    step: 1,
  },
  {
    kind: "number",
    name: "crpMgL",
    label: "PCR",
    min: 0,
    step: 0.1,
    unit: "mg/L",
    helper:
      "Use a concentração quantitativa em mg/L; converta mg/dL × 10. Não há teto clínico imposto pelo escore.",
  },
  {
    kind: "number",
    name: "patientGlobalMm",
    label: "Avaliação global de saúde/atividade",
    min: 0,
    max: 100,
    step: 1,
    unit: "mm",
    helper: "Escala de 0 (melhor saúde/sem atividade) a 100 mm (pior saúde/maior atividade).",
  },
];

export function buildDas28CrpInput(form: SimpleFormState): Das28CrpInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, das28CrpFields, das28CrpInputSchema);
}
