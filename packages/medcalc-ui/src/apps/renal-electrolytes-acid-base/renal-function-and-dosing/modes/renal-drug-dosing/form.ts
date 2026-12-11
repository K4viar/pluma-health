import type { SimpleCalculatorField, SimpleFormState } from "@pluma/medcalc-presentation";
import { parseSchemaForm } from "@pluma/medcalc-presentation";

import {
  renalDrugDosingInputSchema,
  type RenalDrugDosingInput,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/renal-drug-dosing/schema";

type YesNo = "yes" | "no" | "";

export type RenalDrugDosingFormInput = {
  ageYears: string;
  sex: RenalDrugDosingInput["sex"] | "";
  heightCm: string;
  weightKg: string;
  serumCreatinineMgDl: string;
  indexedEgfr: string;
  isPregnant: YesNo;
  hasUnstableCreatinine: YesNo;
  isReceivingKidneyReplacementTherapy: YesNo;
} & SimpleFormState;

export const initialRenalDrugDosingFormInput: RenalDrugDosingFormInput = {
  ageYears: "",
  sex: "",
  heightCm: "",
  weightKg: "",
  serumCreatinineMgDl: "",
  indexedEgfr: "",
  isPregnant: "",
  hasUnstableCreatinine: "",
  isReceivingKidneyReplacementTherapy: "",
};

const sexValues = ["male", "female"] as const;

const renalDrugDosingFields: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageYears", label: "Idade" },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    options: sexValues.map((value) => ({ value, label: value })),
  },
  { kind: "number", name: "heightCm", label: "Altura" },
  { kind: "number", name: "weightKg", label: "Peso atual" },
  { kind: "number", name: "serumCreatinineMgDl", label: "Creatinina sérica" },
  { kind: "number", name: "indexedEgfr", label: "eTFG indexada atual" },
  { kind: "yes-no", name: "isPregnant", label: "Gestação em curso" },
  {
    kind: "yes-no",
    name: "hasUnstableCreatinine",
    label: "Creatinina em mudança rápida ou suspeita de AKI",
  },
  {
    kind: "yes-no",
    name: "isReceivingKidneyReplacementTherapy",
    label: "Diálise ou terapia renal substitutiva",
  },
];

export function parseRenalDrugDosingForm(input: RenalDrugDosingFormInput) {
  return parseSchemaForm(input, renalDrugDosingFields, renalDrugDosingInputSchema, {
    optionalFields: ["indexedEgfr"],
  });
}

export function buildRenalDrugDosingInput(
  input: RenalDrugDosingFormInput,
): RenalDrugDosingInput | null {
  return parseRenalDrugDosingForm(input).input;
}
