import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  ramsayInputSchema,
  type RamsayInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sedation-delirium/modes/ramsay-sedacao/schema";

export const ramsayOptions = [
  {
    value: "1",
    label: "Ramsay 1 — Ansioso, agitado ou inquieto",
  },
  {
    value: "2",
    label: "Ramsay 2 — Cooperativo, orientado e tranquilo",
  },
  {
    value: "3",
    label: "Ramsay 3 — Responde apenas a comandos",
  },
  {
    value: "4",
    label: "Ramsay 4 — Resposta rápida a estímulo",
  },
  {
    value: "5",
    label: "Ramsay 5 — Resposta lenta a estímulo",
  },
  {
    value: "6",
    label: "Ramsay 6 — Sem resposta a estímulo",
  },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "score",
    label: "Ramsay",
    placeholder: "Selecione Ramsay",
    helper:
      "Graus 1–3 em vigília. Nos graus 4–6, avalie a resposta durante o sono a toque glabelar leve ou som forte.",
    options: ramsayOptions,
  },
];

export function buildInput(form: SimpleFormState): RamsayInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, ramsayInputSchema);
}
