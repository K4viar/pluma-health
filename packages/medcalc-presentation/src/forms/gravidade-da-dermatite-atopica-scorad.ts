import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  scoradInputSchema,
  type ScoradInput,
} from "@pluma/medcalc-core/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-dermatite-atopica-scorad/schema";

const scoradIntensityHelper = "Intensidade do sinal: 0 ausente; 1 leve; 2 moderado; 3 intenso.";
const scoradSubjectiveHelper = "Nos últimos 3 dias: 0 nenhum; 10 máximo.";

export const INITIAL_SCORAD_FORM_STATE: Record<keyof ScoradInput, string> = {
  extentPercent: "",
  erythema: "",
  edemaPapulation: "",
  oozingCrusting: "",
  excoriation: "",
  lichenification: "",
  dryness: "",
  pruritus: "",
  sleepLoss: "",
};

export const scoradFields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "extentPercent",
    label: "Extensão acometida",
    helper: "Percentual estimado da superfície corporal acometida (regra dos nove), de 0 a 100%.",
    unit: "%",
    min: 0,
    max: 100,
  },
  {
    kind: "integer",
    name: "erythema",
    label: "Eritema",
    helper: scoradIntensityHelper,
    min: 0,
    max: 3,
  },
  {
    kind: "integer",
    name: "edemaPapulation",
    label: "Edema/papulação",
    helper: scoradIntensityHelper,
    min: 0,
    max: 3,
  },
  {
    kind: "integer",
    name: "oozingCrusting",
    label: "Exsudação/crostas",
    helper: scoradIntensityHelper,
    min: 0,
    max: 3,
  },
  {
    kind: "integer",
    name: "excoriation",
    label: "Escoriação",
    helper: scoradIntensityHelper,
    min: 0,
    max: 3,
  },
  {
    kind: "integer",
    name: "lichenification",
    label: "Liquenificação",
    helper: scoradIntensityHelper,
    min: 0,
    max: 3,
  },
  {
    kind: "integer",
    name: "dryness",
    label: "Xerose",
    helper: scoradIntensityHelper,
    min: 0,
    max: 3,
  },
  {
    kind: "number",
    name: "pruritus",
    label: "Prurido",
    helper: scoradSubjectiveHelper,
    min: 0,
    max: 10,
  },
  {
    kind: "number",
    name: "sleepLoss",
    label: "Perda de sono",
    helper: scoradSubjectiveHelper,
    min: 0,
    max: 10,
  },
];

export function buildScoradInput(form: SimpleFormState): ScoradInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, scoradFields, scoradInputSchema);
}
