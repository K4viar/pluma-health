import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  nafldFibrosisInputSchema,
  type NafldFibrosisInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/liver-fibrosis-risk/modes/fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica/schema";

export const INITIAL_NAFLD_FIBROSIS_FORM_STATE: Record<keyof NafldFibrosisInput, string> = {
  hasCompatibleMasldContext: "",
  ageYears: "",
  bmiKgM2: "",
  glycemicStatus: "",
  astUL: "",
  altUL: "",
  platelets10e9L: "",
  albuminGdl: "",
};

export const nafldFibrosisFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "hasCompatibleMasldContext",
    label: "Há diagnóstico ou contexto clínico compatível com MASLD/DHEM?",
    placeholder: "Confirme a aplicabilidade...",
    helper:
      "O NFS foi derivado em adultos com NAFLD; não é um teste diagnóstico de esteatose ou MASH.",
  },
  { kind: "integer", name: "ageYears", label: "Idade", min: 18, max: 120, step: 1, unit: "anos" },
  { kind: "number", name: "bmiKgM2", label: "IMC", min: 10, max: 80, step: 0.1, unit: "kg/m²" },
  {
    kind: "select",
    name: "glycemicStatus",
    label: "Estado glicêmico",
    placeholder: "Selecione...",
    helper:
      "Glicemia de jejum alterada e diabetes recebem o mesmo coeficiente na fórmula original.",
    options: [
      { value: "normal", label: "Sem alteração glicêmica" },
      { value: "impaired-fasting-glucose", label: "Glicemia de jejum alterada / pré-diabetes" },
      { value: "type2-diabetes", label: "Diabetes tipo 2" },
    ],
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
  {
    kind: "number",
    name: "albuminGdl",
    label: "Albumina",
    min: 0.1,
    max: 8,
    step: 0.1,
    unit: "g/dL",
  },
];

export function buildNafldFibrosisInput(form: SimpleFormState): NafldFibrosisInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, nafldFibrosisFields, nafldFibrosisInputSchema);
}
