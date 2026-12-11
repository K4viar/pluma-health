import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  asthmaControlInputSchema,
  type AsthmaControlInput,
} from "@pluma/medcalc-core/apps/respiratory-oxygenation/classificacao-do-controle-da-asma-gina-2025/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    helper: "Esta versão dos critérios é aplicável a pessoas com 6 anos ou mais.",
    min: 6,
    max: 130,
    step: 1,
    unit: "anos",
  },
  {
    kind: "yes-no",
    name: "hasDaytimeSymptomsMoreThanTwicePerWeek",
    label: "Sintomas diurnos mais de 2 vezes por semana",
  },
  {
    kind: "yes-no",
    name: "hasAnyNightWakingDueToAsthma",
    label: "Qualquer despertar noturno por asma",
  },
  {
    kind: "yes-no",
    name: "hasRelieverUseMoreThanTwicePerWeek",
    label: "SABA de alívio para sintomas mais de 2 vezes por semana",
    helper:
      "Não conte uso preventivo antes de exercício; não se aplica ao reliever ICS-formoterol.",
  },
  {
    kind: "yes-no",
    name: "hasAnyActivityLimitation",
    label: "Qualquer limitação de atividade por asma",
  },
];

export function buildInput(form: SimpleFormState): AsthmaControlInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, asthmaControlInputSchema);
}
