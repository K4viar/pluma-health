import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  aldreteInputSchema,
  type AldreteInput,
} from "@pluma/medcalc-core/apps/perioperative-anesthesia/aldrete-e-kroulik/schema";

const activityOptions = [
  {
    value: "movesFourExtremities",
    label: "Move quatro extremidades voluntariamente ou ao comando",
  },
  { value: "movesTwoExtremities", label: "Move duas extremidades voluntariamente ou ao comando" },
  { value: "movesNoExtremities", label: "Não move extremidades voluntariamente ou ao comando" },
];

const respirationOptions = [
  { value: "deepBreathAndCough", label: "Respira profundamente e tosse livremente" },
  { value: "dyspneaOrLimited", label: "Dispneia, respiração limitada ou taquipneia" },
  { value: "apnea", label: "Apneia ou ventilação mecânica" },
];

const circulationOptions = [
  { value: "bpWithin20Percent", label: "PA dentro de ±20% do pré-anestésico" },
  { value: "bpWithin20To49Percent", label: "PA com variação >20% e <50% do pré-anestésico" },
  { value: "bpBeyond50Percent", label: "PA com variação ≥50% do pré-anestésico" },
];

const consciousnessOptions = [
  { value: "fullyAwake", label: "Completamente acordado" },
  { value: "arousable", label: "Desperta ao chamado" },
  { value: "notResponding", label: "Não responde" },
];

const oxygenationOptions = [
  { value: "saturationAbove92RoomAir", label: "SpO₂ >92% em ar ambiente" },
  { value: "needsOxygenFor90", label: "Precisa O₂ para SpO₂ >90%" },
  { value: "atOrBelow90DespiteOxygen", label: "SpO₂ ≤90% apesar de O₂ suplementar" },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "activity",
    label: "Atividade",
    placeholder: "Selecione a atividade",
    options: activityOptions,
  },
  {
    kind: "select",
    name: "respiration",
    label: "Respiração",
    placeholder: "Selecione a respiração",
    options: respirationOptions,
  },
  {
    kind: "select",
    name: "circulation",
    label: "Circulação",
    placeholder: "Selecione a circulação",
    helper: "Compare a pressão arterial atual com o nível pré-anestésico.",
    options: circulationOptions,
  },
  {
    kind: "select",
    name: "consciousness",
    label: "Consciência",
    placeholder: "Selecione a consciência",
    options: consciousnessOptions,
  },
  {
    kind: "select",
    name: "oxygenation",
    label: "Oxigenação",
    placeholder: "Selecione a oxigenação",
    helper: "Use a SpO₂ medida em ar ambiente ou durante O₂ conforme o descritor.",
    options: oxygenationOptions,
  },
];

export function buildInput(form: SimpleFormState): AldreteInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, aldreteInputSchema);
}
