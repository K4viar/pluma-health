import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  tokuhashiInputSchema,
  type TokuhashiInput,
} from "@pluma/medcalc-core/apps/oncology-hematology/spine-metastasis-prognosis/modes/tokuhashi/schema";

const performanceStatusOptions = [
  { value: "0", label: "ruim, KPS 10-40%" },
  { value: "1", label: "moderado, KPS 50-70%" },
  { value: "2", label: "bom, KPS 80-100%" },
];

const extraspinalBoneMetastasesOptions = [
  { value: "0", label: ">=3 focos" },
  { value: "1", label: "1-2 focos" },
  { value: "2", label: "0 focos" },
];

const vertebralBodyMetastasesOptions = [
  { value: "0", label: ">=3 corpos vertebrais" },
  { value: "1", label: "2 corpos vertebrais" },
  { value: "2", label: "1 corpo vertebral" },
];

const visceralMetastasesOptions = [
  { value: "0", label: "órgão interno maior não removível" },
  { value: "1", label: "órgão interno maior removível" },
  { value: "2", label: "ausentes" },
];

const primaryTumorOptions = [
  { value: "0", label: "pulmão, osteossarcoma, estômago, bexiga, esôfago ou pâncreas" },
  { value: "1", label: "fígado, vesícula biliar ou primário desconhecido" },
  { value: "2", label: "outros" },
  { value: "3", label: "rim ou útero" },
  { value: "4", label: "reto" },
  { value: "5", label: "tireoide, mama, próstata ou carcinoide" },
];

const spinalCordPalsyOptions = [
  { value: "0", label: "completa (Frankel A ou B)" },
  { value: "1", label: "incompleta (Frankel C ou D)" },
  { value: "2", label: "ausente (Frankel E)" },
];

export const tokuhashiFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "performanceStatusPoints",
    label: "Condição geral",
    placeholder: "Selecione KPS...",
    options: performanceStatusOptions,
  },
  {
    kind: "select",
    name: "extraspinalBoneMetastasesPoints",
    label: "Metástases ósseas extraespinhais",
    placeholder: "Selecione número de focos...",
    options: extraspinalBoneMetastasesOptions,
  },
  {
    kind: "select",
    name: "vertebralBodyMetastasesPoints",
    label: "Metástases vertebrais",
    placeholder: "Selecione número de corpos...",
    options: vertebralBodyMetastasesOptions,
  },
  {
    kind: "select",
    name: "visceralMetastasesPoints",
    label: "Metástases viscerais",
    placeholder: "Selecione status visceral...",
    helper:
      "Critério original: órgão interno maior não removível, removível ou ausente. “Removível” é uma definição histórica; confirme tratabilidade atual com a equipe oncológica.",
    options: visceralMetastasesOptions,
  },
  {
    kind: "select",
    name: "primaryTumorPoints",
    label: "Tumor primário",
    placeholder: "Selecione sítio primário...",
    options: primaryTumorOptions,
  },
  {
    kind: "select",
    name: "spinalCordPalsyPoints",
    label: "Paresia medular",
    placeholder: "Selecione Frankel...",
    options: spinalCordPalsyOptions,
  },
];

export function buildTokuhashiInput(form: SimpleFormState): TokuhashiInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, tokuhashiFields, tokuhashiInputSchema, {
    numericSelects: [
      "performanceStatusPoints",
      "extraspinalBoneMetastasesPoints",
      "vertebralBodyMetastasesPoints",
      "visceralMetastasesPoints",
      "primaryTumorPoints",
      "spinalCordPalsyPoints",
    ],
  });
}
