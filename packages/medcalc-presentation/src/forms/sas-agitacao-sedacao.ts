import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  sasInputSchema,
  type SasInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sedation-delirium/modes/sas-agitacao-sedacao/schema";

export const sasOptions = [
  {
    value: "1",
    label: "SAS 1 — Não despertável",
  },
  {
    value: "2",
    label: "SAS 2 — Muito sedado",
  },
  {
    value: "3",
    label: "SAS 3 — Sedado",
  },
  {
    value: "4",
    label: "SAS 4 — Calmo e cooperativo",
  },
  {
    value: "5",
    label: "SAS 5 — Agitado",
  },
  {
    value: "6",
    label: "SAS 6 — Muito agitado",
  },
  {
    value: "7",
    label: "SAS 7 — Agitação perigosa",
  },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "score",
    label: "SAS",
    placeholder: "Selecione a SAS",
    options: sasOptions,
  },
];

export function buildInput(form: SimpleFormState): SasInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, sasInputSchema);
}
