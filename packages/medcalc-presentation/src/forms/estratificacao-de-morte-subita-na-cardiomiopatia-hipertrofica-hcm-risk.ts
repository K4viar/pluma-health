import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  hcmRiskScdInputSchema,
  type HcmRiskScdInput,
} from "@pluma/medcalc-core/apps/cardiovascular/estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    placeholder: "50",
    min: 16,
    max: 80,
    step: 1,
    unit: "anos",
  },
  {
    kind: "number",
    name: "maxWallThicknessMm",
    label: "Espessura máxima do VE",
    placeholder: "20",
    min: 10,
    max: 35,
    step: 1,
    unit: "mm",
    helper:
      "Maior espessura em qualquer segmento do VE. A SBC usa ≥28 mm e a AHA/ACC ≥30 mm como marcadores contemporâneos; o modelo exige cautela em 35 mm.",
  },
  {
    kind: "number",
    name: "leftAtrialDiameterMm",
    label: "Diâmetro do átrio esquerdo",
    placeholder: "45",
    min: 28,
    max: 67,
    step: 1,
    unit: "mm",
    helper: "Diâmetro anteroposterior do átrio esquerdo usado pelo modelo original.",
  },
  {
    kind: "number",
    name: "maxLvotGradientMmHg",
    label: "Gradiente máximo da VSVE",
    placeholder: "30",
    min: 0,
    max: 154,
    step: 1,
    unit: "mmHg",
    helper:
      "Maior gradiente instantâneo em repouso ou com Valsalva; não use gradiente após redução septal.",
  },
  {
    kind: "yes-no",
    name: "hasFamilyHistoryScd",
    label: "História familiar conforme a definição HCM Risk-SCD?",
    helper:
      "Sim se ≥1 familiar de 1º grau morreu subitamente com <40 anos ou com CMH confirmada em qualquer idade. A SBC 2024 usa definição mais ampla.",
  },
  {
    kind: "yes-no",
    name: "hasNsvt",
    label: "TV não sustentada conforme a definição HCM Risk-SCD?",
    helper:
      "Sim para ≥3 batimentos ventriculares, ≥120 bpm e <30 s. A SBC 2024 dá peso próprio apenas a episódios mais frequentes, longos e rápidos.",
  },
  {
    kind: "yes-no",
    name: "hasUnexplainedSyncope",
    label: "Síncope recente suspeita de mecanismo arrítmico",
    helper: "Não inclua síncope vasovagal ou claramente relacionada à obstrução da VSVE.",
  },
  {
    kind: "yes-no",
    name: "hasPriorCardiacArrestVfOrSustainedVt",
    label: "Parada cardíaca, FV ou TV sustentada prévia?",
    helper:
      "Se presente, trata-se de prevenção secundária e o HCM Risk-SCD não deve orientar a indicação.",
  },
  {
    kind: "yes-no",
    name: "hasLvefBelow50Percent",
    label: "FEVE <50%?",
    helper: "Marcador contemporâneo de alto risco que não integra a fórmula numérica HCM Risk-SCD.",
  },
  {
    kind: "yes-no",
    name: "hasLvApicalAneurysm",
    label: "Aneurisma apical do VE?",
    helper: "Marcador contemporâneo que não integra a fórmula numérica HCM Risk-SCD.",
  },
  {
    kind: "yes-no",
    name: "hasExtensiveLge",
    label: "Realce tardio ≥15% da massa do VE?",
    helper:
      "Use quantificação ou avaliação especializada; esse marcador não integra a fórmula numérica HCM Risk-SCD.",
  },
];

export function buildInput(form: SimpleFormState): HcmRiskScdInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, hcmRiskScdInputSchema);
}
