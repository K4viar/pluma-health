import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { goldAbeInputSchema } from "@pluma/medcalc-core/apps/respiratory-oxygenation/gold-abe/schema";

const spirometry = "Espirometria pós-broncodilatador";
const history = "Exacerbações nos últimos 12 meses";
const symptoms = "Sintomas";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "edition",
    label: "Edição clínica",
    defaultValue: "gold-2026",
    options: [
      { value: "gold-2026", label: "GOLD 2026" },
      { value: "pcdt-2025", label: "PCDT Brasil 2025" },
    ],
  },
  {
    kind: "number",
    name: "fev1FvcRatio",
    label: "VEF₁/CVF",
    max: 1,
    helper: "Informe como razão de 0 a 1. Por exemplo, 0,65 para 65%.",
    section: spirometry,
  },
  {
    kind: "number",
    name: "fev1PercentPredicted",
    label: "VEF₁ (opcional)",
    unit: "% do previsto",
    section: spirometry,
  },
  {
    kind: "integer",
    name: "moderateExacerbations",
    label: "Exacerbações moderadas",
    min: 0,
    helper: "Tratadas ambulatorialmente com antibiótico ou corticoide sistêmico.",
    section: history,
  },
  {
    kind: "integer",
    name: "severeExacerbations",
    label: "Exacerbações com hospitalização",
    min: 0,
    helper: "Conte cada episódio na maior gravidade.",
    section: history,
  },
  {
    kind: "select",
    name: "symptomScale",
    label: "Escala para determinar o grupo",
    helper:
      "Escolha uma escala se informar os dois escores. O histórico pode definir grupo E sem escore de sintomas.",
    options: [
      { value: "mmrc", label: "mMRC" },
      { value: "cat", label: "CAT/CAAT" },
    ],
    section: symptoms,
  },
  {
    kind: "select",
    name: "mmrc",
    label: "Dispneia pela mMRC",
    options: [
      { value: "0", label: "0 · Dispneia só aos esforços intensos" },
      { value: "1", label: "1 · Dispneia ao apressar-se ou subir um leve aclive" },
      { value: "2", label: "2 · Anda mais devagar que seus pares ou para no próprio ritmo" },
      { value: "3", label: "3 · Para após cerca de 100 m ou poucos minutos em terreno plano" },
      { value: "4", label: "4 · Dispneia impede sair de casa ou ocorre ao vestir-se" },
    ],
    section: symptoms,
  },
  {
    kind: "integer",
    name: "cat",
    label: "Total CAT/CAAT",
    min: 0,
    max: 40,
    unit: "pontos",
    section: symptoms,
  },
];

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, goldAbeInputSchema, {
    optionalFields: ["fev1PercentPredicted", "symptomScale", "mmrc", "cat"],
    numericSelects: ["mmrc"],
  });
}
