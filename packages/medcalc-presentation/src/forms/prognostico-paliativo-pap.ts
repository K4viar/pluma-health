import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  papInputSchema,
  type PapInput,
} from "@pluma/medcalc-core/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-pap/schema";

const kpsBandOptions = [
  { value: "at-least-30", label: "KPS ≥30%" },
  { value: "10-20", label: "KPS 10–20%" },
];

const clinicalPredictionOptions = [
  { value: "over-12", label: ">12 semanas" },
  { value: "11-12", label: "11-12 semanas" },
  { value: "9-10", label: "9-10 semanas" },
  { value: "7-8", label: "7-8 semanas" },
  { value: "5-6", label: "5-6 semanas" },
  { value: "3-4", label: "3-4 semanas" },
  { value: "1-2", label: "1-2 semanas" },
];

const wbcBandOptions = [
  { value: "4.8-to-8.5", label: "4,8–8,5 × 10⁹/L" },
  { value: "over-8.5-to-11", label: ">8,5–11 × 10⁹/L" },
  { value: "over-11", label: ">11 × 10⁹/L" },
];

const lymphocyteBandOptions = [
  { value: "20-to-40", label: "20–40%" },
  { value: "12-19.9", label: "12-19,9%" },
  { value: "less-than-12", label: "<12%" },
];

export const papFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "hasDyspnea",
    label: "Dispneia",
    booleanPolicy: "required-explicit",
  },
  {
    kind: "yes-no",
    name: "hasAnorexia",
    label: "Anorexia",
    booleanPolicy: "required-explicit",
  },
  {
    kind: "select",
    name: "kpsBand",
    label: "Karnofsky",
    placeholder: "Selecione...",
    options: kpsBandOptions,
  },
  {
    kind: "select",
    name: "clinicalPredictionWeeks",
    label: "Predição clínica de sobrevida",
    placeholder: "Selecione...",
    options: clinicalPredictionOptions,
  },
  {
    kind: "select",
    name: "wbcBand",
    label: "Leucócitos totais",
    helper: "A tabela original não atribui pontos a contagens abaixo de 4,8 × 10⁹/L.",
    placeholder: "Selecione...",
    options: wbcBandOptions,
  },
  {
    kind: "select",
    name: "lymphocytePercentBand",
    label: "Linfócitos",
    helper: "A tabela original não atribui pontos acima de 40%.",
    placeholder: "Selecione...",
    options: lymphocyteBandOptions,
  },
];

export function buildPapInput(form: SimpleFormState): PapInput | null {
  return parseInput(form).input;
}

function normalizePresence(value: SimpleFormState[string]) {
  if (value === "present") return "yes";
  if (value === "absent") return "no";
  return value;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(
    {
      ...form,
      hasDyspnea: normalizePresence(form["hasDyspnea"]),
      hasAnorexia: normalizePresence(form["hasAnorexia"]),
    },
    papFields,
    papInputSchema,
  );
}
