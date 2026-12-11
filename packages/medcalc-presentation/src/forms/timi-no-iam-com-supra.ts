import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  timiStemiInputSchema,
  type TimiStemiInput,
} from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-com-supra/schema";

const ageBandOptions = [
  { value: "under-65", label: "<65 anos" },
  { value: "65-74", label: "65-74 anos" },
  { value: "75-or-older", label: ">=75 anos" },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "ageBand",
    label: "Idade",
    placeholder: "Selecione a faixa etária",
    options: ageBandOptions,
  },
  {
    kind: "yes-no",
    name: "hasDiabetesHypertensionOrAngina",
    label: "Diabetes, hipertensão ou angina",
  },
  { kind: "yes-no", name: "hasSystolicBpLessThan100", label: "PAS <100 mmHg" },
  { kind: "yes-no", name: "hasHeartRateGreaterThan100", label: "FC >100 bpm" },
  { kind: "yes-no", name: "hasKillipClassIiToIv", label: "Killip II-IV" },
  { kind: "yes-no", name: "hasWeightLessThan67Kg", label: "Peso <67 kg" },
  { kind: "yes-no", name: "hasAnteriorStElevationOrLbbb", label: "Supra anterior ou BRE" },
  {
    kind: "yes-no",
    name: "hasTimeToTreatmentGreaterThanFourHours",
    label: "Tempo até tratamento >4h",
  },
];

export function buildInput(form: SimpleFormState): TimiStemiInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, timiStemiInputSchema);
}
