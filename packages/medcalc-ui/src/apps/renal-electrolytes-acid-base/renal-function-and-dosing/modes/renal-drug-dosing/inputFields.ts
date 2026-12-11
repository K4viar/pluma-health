import type { CalculatorSegmentedItem } from "../../../../../shared/components/calculator/index";
import type { SimpleCalculatorField } from "@pluma/medcalc-presentation";
import type { RenalDrugDosingFormInput } from "./form";
type NumericField = "heightCm" | "weightKg" | "serumCreatinineMgDl" | "indexedEgfr";
export const NUMERIC_FIELDS: [NumericField, string, string, number, number][] = [
  ["heightCm", "Altura", "cm", 120, 230],
  ["weightKg", "Peso atual", "kg", 25, 350],
  ["serumCreatinineMgDl", "Creatinina sérica", "mg/dL", 0.1, 30],
  ["indexedEgfr", "eTFG indexada atual (opcional)", "mL/min/1,73 m²", 1, 200],
];
export const SEX_ITEMS = [
  { value: "male", label: "Homem" },
  { value: "female", label: "Mulher" },
] satisfies CalculatorSegmentedItem<RenalDrugDosingFormInput["sex"]>[];
export const PATIENT_INPUT_FIELDS: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageYears", label: "Idade", unit: "anos", min: 18, max: 120 },
  { kind: "select", name: "sex", label: "Sexo", options: SEX_ITEMS },
  ...NUMERIC_FIELDS.map(([name, label, unit, min, max]): SimpleCalculatorField => ({
    kind: "number",
    name,
    label,
    unit,
    min,
    max,
  })),
];
