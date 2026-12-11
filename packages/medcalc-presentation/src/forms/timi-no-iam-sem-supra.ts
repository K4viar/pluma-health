import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  timiNsteInputSchema,
  type TimiNsteInput,
} from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-sem-supra/schema";

export const timiNsteFields: SimpleCalculatorField[] = [
  { kind: "yes-no", name: "isAgeAtLeast65", label: "Idade >=65 anos", placeholder: "Selecione" },
  {
    kind: "yes-no",
    name: "hasAtLeastThreeCadRiskFactors",
    label: ">=3 fatores de risco para DAC",
    placeholder: "Selecione",
    helper: "História familiar, hipertensão, hipercolesterolemia, diabetes ou tabagismo atual.",
  },
  {
    kind: "yes-no",
    name: "hasKnownCadStenosisAtLeast50Percent",
    label: "DAC conhecida com estenose >=50%",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "hasAspirinUseInPastSevenDays",
    label: "Uso de AAS nos últimos 7 dias",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "hasSevereAnginaInPast24Hours",
    label: ">=2 episódios de angina em 24h",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "hasStDeviationAtLeastHalfMm",
    label: "Desvio de ST >=0,5 mm",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "hasPositiveCardiacMarker",
    label: "Marcador cardíaco positivo",
    placeholder: "Selecione",
  },
];

export function buildTimiNsteInput(form: SimpleFormState): TimiNsteInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, timiNsteFields, timiNsteInputSchema);
}
