import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  benzodiazepineConversionInputSchema,
  type BenzodiazepineConversionInput,
} from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-benzodiazepinicos/schema";

const benzodiazepineOptions = [
  { value: "diazepam", label: "Diazepam" },
  { value: "alprazolam", label: "Alprazolam" },
  { value: "chlordiazepoxide", label: "Clordiazepóxido" },
  { value: "clobazam", label: "Clobazam" },
  { value: "clonazepam", label: "Clonazepam" },
  { value: "lorazepam", label: "Lorazepam" },
  { value: "nitrazepam", label: "Nitrazepam" },
  { value: "oxazepam", label: "Oxazepam" },
  { value: "temazepam", label: "Temazepam" },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "fromBenzodiazepine",
    label: "Benzodiazepínico de origem",
    clearFieldsOnChange: ["doseMg"],
    placeholder: "Selecione a origem",
    helper:
      "Use a apresentação oral e o mesmo intervalo de administração em ambas as opções. Ao trocar a origem, informe novamente a dose desse medicamento.",
    options: benzodiazepineOptions,
  },
  {
    kind: "select",
    name: "toBenzodiazepine",
    label: "Benzodiazepínico de destino",
    placeholder: "Selecione o destino",
    options: benzodiazepineOptions,
  },
  {
    kind: "number",
    name: "doseMg",
    label: "Dose oral de origem",
    helper: "Não use doses IV, IM, intranasais ou formulações de sedação/procedimento.",
    unit: "mg",
    min: 0.01,
    step: 0.01,
  },
];

export function buildInput(form: SimpleFormState): BenzodiazepineConversionInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, benzodiazepineConversionInputSchema);
}
