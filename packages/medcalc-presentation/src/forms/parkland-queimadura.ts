import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  parklandInputSchema,
  type ParklandInput,
} from "@pluma/medcalc-core/apps/emergency-trauma/parkland-queimadura/schema";

export const parklandFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "protocol",
    label: "Protocolo de volume inicial",
    placeholder: "Selecione MS ou ABA 2024",
    options: [
      { value: "brazil-ms-4", label: "Brasil — Ministério da Saúde" },
      { value: "aba-2024-2", label: "American Burn Association 2024" },
    ],
    helper: "Os coeficientes não são intercambiáveis: selecione a diretriz adotada no atendimento.",
  },
  { kind: "number", name: "ageYears", label: "Idade", unit: "anos", min: 18, max: 120, step: 1 },
  {
    kind: "yes-no",
    name: "hasRenalOrHeartFailure",
    label: "Insuficiência renal ou insuficiência cardíaca congestiva",
    placeholder: "Selecione...",
  },
  { kind: "number", name: "weightKg", label: "Peso", unit: "kg", min: 1 },
  {
    kind: "number",
    name: "tbsaPercent",
    label: "Superfície corporal queimada",
    unit: "%",
    min: 0.1,
    max: 100,
    helper: "Inclua apenas queimaduras de espessura parcial ou total.",
  },
  {
    kind: "number",
    name: "hoursSinceBurn",
    label: "Horas desde a queimadura",
    unit: "h",
    min: 0,
    max: 24,
    step: 0.5,
  },
  {
    kind: "number",
    name: "fluidAlreadyGivenMl",
    label: "Cristaloide já administrado desde a queimadura",
    unit: "mL",
    min: 0,
    step: 50,
    helper: "Informe 0 somente se nenhum volume de ressuscitação foi administrado.",
  },
];

export function buildParklandInput(form: SimpleFormState): ParklandInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, parklandFields, parklandInputSchema);
}
