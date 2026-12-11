import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  estimatedBloodVolumeInputSchema,
  type EstimatedBloodVolumeInput,
} from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/volemia-estimada/schema";

export const estimatedBloodVolumeFields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    unit: "anos",
    min: 18,
    max: 130,
    helper: "Esta calculadora se destina a pessoas com 18 anos ou mais.",
  },
  {
    kind: "number",
    name: "heightCm",
    label: "Altura",
    unit: "cm",
    min: 100,
    max: 260,
    helper: "Informe a altura medida; a equação converte cm para metros antes de elevar ao cubo.",
  },
  {
    kind: "number",
    name: "weightKg",
    label: "Peso",
    unit: "kg",
    min: 0,
    max: 500,
    helper:
      "Informe o peso corporal medido, em quilogramas e maior que zero. Edema, gestação e amputação podem comprometer a estimativa de Nadler.",
  },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    placeholder: "Selecione sexo...",
    helper:
      "Selecione o ramo feminino/masculino do modelo original; aplicabilidade fora desse desenho não foi estabelecida.",
    options: [
      { value: "female", label: "Feminino" },
      { value: "male", label: "Masculino" },
    ],
  },
];

export function buildEstimatedBloodVolumeInput(
  form: SimpleFormState,
): EstimatedBloodVolumeInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, estimatedBloodVolumeFields, estimatedBloodVolumeInputSchema);
}
