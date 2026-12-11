import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  phenytoinLevelInputSchema,
  type PhenytoinLevelInput,
} from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/nivel-serico-total-de-fenitoina/schema";

export const phenytoinLevelFields: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageYears", label: "Idade", min: 18, max: 120, unit: "anos" },
  {
    kind: "number",
    name: "measuredTotalLevelMcgMl",
    label: "Fenitoína total medida",
    min: 0.1,
    max: 100,
    step: 0.1,
    unit: "mcg/mL",
  },
  {
    kind: "number",
    name: "albuminGdl",
    label: "Albumina",
    min: 0.5,
    max: 6,
    step: 0.1,
    unit: "g/dL",
  },
  {
    kind: "select",
    name: "renalFailureOrUremia",
    label: "Função renal e uremia",
    placeholder: "Selecione",
    options: [
      { value: "no", label: "Sem doença renal relevante ou uremia" },
      { value: "clearance-below-20", label: "ClCr documentada abaixo de 20 mL/min" },
      { value: "renal-other", label: "Doença renal ou uremia sem ClCr documentada abaixo de 20" },
    ],
  },
  {
    kind: "yes-no",
    name: "hasHepaticDisease",
    label: "Doença hepática relevante?",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "isPregnant",
    label: "Gestação atual?",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "isCriticallyIll",
    label: "Doença crítica ou internação em UTI?",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "hasProteinBindingDisplacerOrAlteration",
    label:
      "Albumina abaixo da referência local, fármaco deslocador ou outra alteração da ligação proteica?",
    placeholder: "Selecione",
    helper:
      "Ex.: valproato e outras situações que alterem de modo relevante a ligação da fenitoína à albumina.",
  },
];

export function buildPhenytoinLevelInput(form: SimpleFormState): PhenytoinLevelInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, phenytoinLevelFields, phenytoinLevelInputSchema, {
    mapInput: ({ renalFailureOrUremia, ...values }) => ({
      ...values,
      renalFailureOrUremia:
        renalFailureOrUremia === undefined ? undefined : renalFailureOrUremia !== "no",
      ...(renalFailureOrUremia === "clearance-below-20" && { creatinineClearanceBelow20: true }),
    }),
  });
}
