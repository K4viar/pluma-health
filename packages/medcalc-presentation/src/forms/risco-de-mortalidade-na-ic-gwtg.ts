import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  gwtgHfInputSchema,
  type GwtgHfInput,
} from "@pluma/medcalc-core/apps/cardiovascular/heart-failure-risk/modes/risco-de-mortalidade-na-ic-gwtg/schema";

export const gwtgHfFields: SimpleCalculatorField[] = [
  { kind: "number", name: "ageYears", label: "Idade", min: 18, max: 120, step: 1, unit: "anos" },
  {
    kind: "number",
    name: "systolicBpMmHg",
    label: "Pressão arterial sistólica",
    min: 40,
    max: 260,
    step: 1,
    unit: "mmHg",
  },
  {
    kind: "number",
    name: "bloodUreaNitrogenMgDl",
    label: "BUN (nitrogênio ureico)",
    min: 0,
    max: 250,
    step: 1,
    unit: "mg/dL",
    helper:
      "Informe BUN, não ureia total. Se o laboratório reportar ureia, confirme a conversão antes de usar.",
  },
  {
    kind: "number",
    name: "heartRateBpm",
    label: "Frequência cardíaca",
    min: 20,
    max: 260,
    step: 1,
    unit: "bpm",
  },
  {
    kind: "number",
    name: "sodiumMEqL",
    label: "Sódio",
    min: 110,
    max: 180,
    step: 1,
    unit: "mEq/L",
  },
  { kind: "yes-no", name: "hasCopd", label: "DPOC", placeholder: "Selecione..." },
  {
    kind: "yes-no",
    name: "isBlackRace",
    label: "Raça autodeclarada negra (modelo original)",
    placeholder: "Selecione...",
    helper:
      "Variável social do modelo norte-americano original; não representa biologia individual.",
  },
];

export function buildGwtgHfInput(form: SimpleFormState): GwtgHfInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, gwtgHfFields, gwtgHfInputSchema);
}
