import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  paduaInputSchema,
  type PaduaInput,
} from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/padua/schema";

export const paduaFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "activeCancer",
    label: "Câncer ativo",
    placeholder: "Selecione",
    helper: "Metástase local/distante ou quimio/radioterapia nos últimos 6 meses.",
  },
  {
    kind: "yes-no",
    name: "previousVte",
    label: "TEV prévio",
    placeholder: "Selecione",
    helper: "Exclui trombose venosa superficial.",
  },
  {
    kind: "yes-no",
    name: "reducedMobility",
    label: "Mobilidade reduzida",
    placeholder: "Selecione",
    helper: "Repouso no leito com privilégio de banheiro por pelo menos 3 dias.",
  },
  {
    kind: "yes-no",
    name: "thrombophilia",
    label: "Trombofilia conhecida",
    placeholder: "Selecione",
    helper: "Inclui deficiência de AT, proteína C/S, fator V Leiden, G20210A ou SAF.",
  },
  {
    kind: "yes-no",
    name: "recentTraumaOrSurgery",
    label: "Trauma ou cirurgia ≤1 mês",
    placeholder: "Selecione",
  },
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    helper: "Padua foi validado em pacientes clínicos adultos hospitalizados.",
    min: 18,
    max: 120,
    unit: "anos",
  },
  {
    kind: "yes-no",
    name: "heartOrRespFailure",
    label: "Insuficiência cardíaca ou respiratória",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "acuteMiOrStroke",
    label: "IAM ou AVC isquêmico agudo",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "acuteInfectionOrRheum",
    label: "Infecção aguda ou doença reumatológica",
    placeholder: "Selecione",
  },
  { kind: "number", name: "bmi", label: "IMC", min: 5, max: 80, step: 0.1, unit: "kg/m²" },
  { kind: "yes-no", name: "hormonalTherapy", label: "Terapia hormonal", placeholder: "Selecione" },
];

export function buildPaduaInput(form: SimpleFormState): PaduaInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, paduaFields, paduaInputSchema);
}
