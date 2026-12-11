import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  ppiInputSchema,
  type PpiInput,
  type PpiDeliriumStatus,
} from "@pluma/medcalc-core/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-ppi/schema";

const ppsBandOptions = [
  { value: "60-100", label: "PPS ≥60%" },
  { value: "30-50", label: "PPS 30–50%" },
  { value: "10-20", label: "PPS 10–20%" },
];

const oralIntakeOptions = [
  { value: "normal", label: "Normal" },
  { value: "parenteral-nutrition", label: "Nutrição parenteral total ou parcial" },
  { value: "reduced", label: "Reduzida, mais que poucos goles" },
  { value: "mouthfuls-or-less", label: "Poucos goles ou menos" },
];

export const ppiPresenceSchema = Schema.Literals(["absent", "present"]);

export type PpiPresence = typeof ppiPresenceSchema.Type;

export const ppiPresenceOptions: { value: PpiPresence; label: string }[] = [
  { value: "absent", label: "Ausente (0)" },
  { value: "present", label: "Presente" },
];

export const ppiDeliriumStatusOptions: { value: PpiDeliriumStatus; label: string }[] = [
  { value: "absent", label: "Ausente" },
  {
    value: "single-medication-reversible",
    label: "Causado apenas por um medicamento e potencialmente reversível",
  },
  { value: "present", label: "Presente, sem essa causa medicamentosa isolada" },
];

export const ppiFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "ppsBand",
    label: "PPS",
    placeholder: "Selecione...",
    options: ppsBandOptions,
  },
  {
    kind: "select",
    name: "oralIntake",
    label: "Ingesta oral",
    placeholder: "Selecione...",
    options: oralIntakeOptions,
  },
  {
    kind: "select",
    name: "hasEdema",
    label: "Edema",
    placeholder: "Selecione...",
    options: ppiPresenceOptions,
  },
  {
    kind: "select",
    name: "hasDyspneaAtRest",
    label: "Dispneia em repouso",
    placeholder: "Selecione...",
    options: ppiPresenceOptions,
  },
  {
    kind: "select",
    name: "deliriumStatus",
    label: "Delirium para o PPI",
    placeholder: "Selecione...",
    helper:
      "O PPI exclui da pontuação o delirium atribuído exclusivamente a um único medicamento e potencialmente reversível.",
    options: ppiDeliriumStatusOptions,
  },
];

export function buildPpiInput(form: SimpleFormState): PpiInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, ppiFields, ppiInputSchema, {
    mapInput: (values) => ({
      ...values,
      hasEdema: values["hasEdema"] === "present",
      hasDyspneaAtRest: values["hasDyspneaAtRest"] === "present",
    }),
  });
}
