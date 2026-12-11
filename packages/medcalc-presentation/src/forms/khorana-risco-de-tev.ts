import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  khoranaInputSchema,
  type KhoranaCancerSite,
  type KhoranaInput,
} from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/khorana-risco-de-tev/schema";

const khoranaCancerSiteOptions = [
  { value: "very-high-risk", label: "Estômago ou pâncreas" },
  { value: "high-risk", label: "Pulmão, linfoma, ginecológico, bexiga ou testículo" },
  { value: "other", label: "Outro sítio" },
] satisfies { value: KhoranaCancerSite; label: string }[];

export const khoranaFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "isAdult",
    label: "Paciente com 18 anos ou mais?",
    helper: "Khorana foi derivado em pacientes oncológicos adultos iniciando quimioterapia.",
  },
  {
    kind: "select",
    name: "cancerSite",
    label: "Sítio do câncer",
    placeholder: "Selecione o sítio",
    options: khoranaCancerSiteOptions,
  },
  {
    kind: "number",
    name: "platelets10e9L",
    label: "Plaquetas",
    min: 0,
    max: 2000,
    unit: "x10^9/L",
  },
  {
    kind: "number",
    name: "hemoglobinGdl",
    label: "Hemoglobina",
    min: 2,
    max: 25,
    step: 0.1,
    unit: "g/dL",
  },
  {
    kind: "yes-no",
    name: "usesEsa",
    label: "Agente estimulador de eritropoiese",
    placeholder: "Selecione",
  },
  {
    kind: "number",
    name: "leukocytes10e9L",
    label: "Leucócitos",
    min: 0,
    max: 200,
    step: 0.1,
    unit: "x10^9/L",
  },
  { kind: "number", name: "bmi", label: "IMC", min: 5, max: 80, step: 0.1, unit: "kg/m²" },
];

export function buildKhoranaInput(form: SimpleFormState): KhoranaInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, khoranaFields, khoranaInputSchema);
}
