import { parseSchemaForm } from "../index";
import type { SimpleCalculatorField, SimpleFormState } from "../index";

import {
  das28EsrInputSchema,
  type Das28EsrInput,
} from "@pluma/medcalc-core/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-vhs-artrite-reumatoide/schema";

export const INITIAL_DAS28_ESR_FORM_STATE: Record<keyof Das28EsrInput, string> = {
  tenderJointCount28: "",
  swollenJointCount28: "",
  esrMmH: "",
  patientGlobalMm: "",
};

export const das28EsrFields: SimpleCalculatorField[] = [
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
    name: "esrMmH",
    label: "VHS",
    min: 1,
    step: 1,
    unit: "mm/h",
    helper:
      "Use VHS/VSG em mm/h, com mínimo de 1 mm/h para manter o domínio clínico do DAS28. Não há teto clínico imposto pelo escore.",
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

export function buildDas28EsrInput(form: SimpleFormState): Das28EsrInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, das28EsrFields, das28EsrInputSchema);
}
