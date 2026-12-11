import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  fib4InputSchema,
  type Fib4Input,
} from "@pluma/medcalc-core/apps/gastro-hepatology/liver-fibrosis-risk/modes/fib-4/schema";

export const INITIAL_FIB4_FORM_STATE: Record<keyof Fib4Input, string> = {
  clinicalContext: "",
  ageYears: "",
  hasAcuteIllness: "",
  astUL: "",
  altUL: "",
  platelets10e9L: "",
};

export const fib4Fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "clinicalContext",
    label: "Contexto clínico para interpretação",
    placeholder: "Selecione a via clínica...",
    helper: "Os pontos de corte de FIB-4 não são universais; a escolha define a diretriz aplicada.",
    options: [
      {
        value: "masld-prediabetes-or-type2-diabetes",
        label: "MASLD/DHEM com pré-diabetes ou DM2 (SBD 2025)",
      },
      { value: "masld-other", label: "MASLD/DHEM sem pré-diabetes ou DM2 (EASL 2024)" },
      { value: "chronic-hepatitis-c", label: "Hepatite C crônica (PCDT MS 2026)" },
    ],
  },
  { kind: "integer", name: "ageYears", label: "Idade", min: 18, max: 120, step: 1, unit: "anos" },
  {
    kind: "yes-no",
    name: "hasAcuteIllness",
    label: "Paciente está agudamente enfermo?",
    placeholder: "Confirme a aplicabilidade...",
    helper:
      "A AASLD orienta não usar FIB-4 durante doença aguda; confirme explicitamente antes do cálculo.",
  },
  { kind: "number", name: "astUL", label: "AST", min: 1, max: 5000, step: 1, unit: "U/L" },
  { kind: "number", name: "altUL", label: "ALT", min: 1, max: 5000, step: 1, unit: "U/L" },
  {
    kind: "number",
    name: "platelets10e9L",
    label: "Plaquetas",
    min: 1,
    max: 2000,
    step: 1,
    unit: "× 10⁹/L",
  },
];

export function buildFib4Input(form: SimpleFormState): Fib4Input | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fib4Fields, fib4InputSchema);
}
