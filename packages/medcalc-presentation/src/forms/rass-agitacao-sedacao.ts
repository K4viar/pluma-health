import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  rassInputSchema,
  type RassInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sedation-delirium/modes/rass-agitacao-sedacao/schema";

export const rassOptions = [
  {
    value: "4",
    label: "RASS +4 — Combativo",
  },
  {
    value: "3",
    label: "RASS +3 — Muito agitado",
  },
  {
    value: "2",
    label: "RASS +2 — Agitado",
  },
  {
    value: "1",
    label: "RASS +1 — Inquieto",
  },
  {
    value: "0",
    label: "RASS 0 — Alerta e calmo",
  },
  {
    value: "-1",
    label: "RASS -1 — Sonolento",
  },
  {
    value: "-2",
    label: "RASS -2 — Sedação leve",
  },
  {
    value: "-3",
    label: "RASS -3 — Sedação moderada",
  },
  {
    value: "-4",
    label: "RASS -4 — Sedação profunda",
  },
  {
    value: "-5",
    label: "RASS -5 — Não despertável",
  },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "score",
    label: "RASS",
    placeholder: "Selecione o RASS",
    options: rassOptions,
    helper:
      "Sequência de avaliação: observe primeiro; se não estiver alerta, chame pela voz; sem resposta à voz, aplique estímulo físico.",
  },
];

export function buildInput(form: SimpleFormState): RassInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, rassInputSchema);
}
