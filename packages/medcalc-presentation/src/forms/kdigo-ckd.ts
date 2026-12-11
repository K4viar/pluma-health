import { Option, Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { fields as ckdEpiFields } from "./clearance-de-creatinina-ckd-epi";
import { ckdEpiInputSchema } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-ckd-epi/schema";
import {
  enteredInputSchema,
  estimatedDraftSchema,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-ckd/schema";

const source: SimpleCalculatorField = {
  kind: "select",
  name: "egfrSource",
  label: "Fonte da TFGe",
  defaultValue: "entered",
  options: [
    { value: "entered", label: "Informar TFGe" },
    { value: "ckd-epi", label: "Estimar com CKD-EPI 2021" },
  ],
};

const shared: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "acrMgG",
    label: "Relação albumina/creatinina urinária (RAC)",
    unit: "mg/g",
    min: 0,
    helper: "Use a RAC urinária. Confira a unidade do laboratório.",
  },
  {
    kind: "yes-no",
    name: "persistentAtLeastThreeMonths",
    label: "Há evidência de persistência por pelo menos três meses?",
    booleanPolicy: "optional-unknown",
  },
  {
    kind: "yes-no",
    name: "otherKidneyDamage",
    label: "Há outro marcador de lesão renal?",
    helper:
      "Por exemplo, alterações estruturais, do sedimento, da histologia ou antecedente de transplante renal.",
    booleanPolicy: "optional-unknown",
  },
  {
    kind: "text",
    name: "cause",
    label: "Causa conhecida (opcional)",
    placeholder: "Indeterminada",
  },
];

const entered: SimpleCalculatorField[] = [
  { kind: "number", name: "indexedEgfr", label: "TFGe indexada", unit: "mL/min/1,73 m²", min: 0 },
  { kind: "integer", name: "ageYears", label: "Idade", unit: "anos", min: 0, max: 130 },
];

const estimated = ckdEpiFields.map((field): SimpleCalculatorField =>
  field.kind === "yes-no" ? { ...field, booleanPolicy: "optional-unknown" } : field,
);

export const fields = [
  source,
  ...entered,
  ...estimated.filter((field) => field.name !== "ageYears"),
  ...shared,
];

export function parseInput(form: SimpleFormState) {
  const useEstimate = form["egfrSource"] === "ckd-epi";
  const measurementFields = useEstimate ? estimated : entered;
  const activeFields = [...measurementFields, ...shared];
  const optionalFields = activeFields.map((field) => field.name);
  const activeFieldNames = [source.name, ...optionalFields];
  const options = { optionalFields, integerFields: ["ageYears"] };
  if (!useEstimate) {
    return {
      ...parseSchemaForm(form, activeFields, enteredInputSchema, options),
      activeFieldNames,
    };
  }

  const parsed = parseSchemaForm(form, activeFields, estimatedDraftSchema, options);
  if (!parsed.input) return { ...parsed, input: null, activeFieldNames };
  const { ageYears, sex, serumCreatinineMgDl, isPregnant, hasUnstableCreatinine, ...context } =
    parsed.input;
  const estimate = Schema.decodeUnknownOption(ckdEpiInputSchema)({
    ageYears,
    sex,
    serumCreatinineMgDl,
    isPregnant,
    hasUnstableCreatinine,
  });
  return {
    ...parsed,
    input: { ...context, ckdEpi: Option.isSome(estimate) ? estimate.value : undefined },
    activeFieldNames,
  };
}
