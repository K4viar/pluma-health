import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  candidaScoreInputSchema,
  type CandidaScoreInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/candida-escore/schema";

export const fields: SimpleCalculatorField[] = [
  { kind: "yes-no", name: "isAdult", label: "Paciente com 18 anos ou mais?" },
  { kind: "yes-no", name: "isNonNeutropenic", label: "Paciente não neutropênico?" },
  {
    kind: "yes-no",
    name: "hasAtLeastSevenDaysInIcu",
    label: "Permanência em UTI de pelo menos 7 dias?",
  },
  {
    kind: "yes-no",
    name: "isCandidaColonizationAssessed",
    label: "Colonização por Candida foi avaliada?",
    helper:
      "A coorte derivadora realizou culturas de vigilância prospectivas em diferentes sítios.",
  },
  {
    kind: "yes-no",
    name: "hasSevereSepsis",
    label: "Sepse grave (termo histórico Sepsis-2)",
    helper:
      "Variável original: sepse associada a disfunção orgânica pela definição vigente no estudo; não é uma categoria atual Sepsis-3.",
  },
  {
    kind: "yes-no",
    name: "hasSurgery",
    label: "Admissão cirúrgica ou cirurgia de grande porte durante a UTI",
    helper:
      "Considere a admissão cirúrgica e também cirurgia de grande porte realizada durante a internação na UTI.",
  },
  {
    kind: "yes-no",
    name: "hasMultifocalCandidaColonization",
    label: "Colonização multifocal por Candida",
    helper:
      "Isolamento simultâneo em pelo menos dois sítios não contíguos; as espécies isoladas podem ser diferentes.",
  },
  { kind: "yes-no", name: "hasTotalParenteralNutrition", label: "Nutrição parenteral total" },
];

export function buildInput(form: SimpleFormState): CandidaScoreInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, candidaScoreInputSchema);
}
