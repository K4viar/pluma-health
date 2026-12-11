import {
  upperGiBleedInputSchema,
  type UpperGiBleedInput,
} from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/upper-gi-bleed/schema";
import type { SimpleCalculatorField } from "@pluma/medcalc-presentation";
import { parseSchemaForm } from "@pluma/medcalc-presentation";

export type UpperGiBleedCheckField = "melena" | "syncope" | "hepaticDisease" | "cardiacFailure";

export type UpperGiBleedFormInput = {
  ageYears: string;
  bunValue: string;
  bunUnit: UpperGiBleedInput["bun"]["unit"];
  hemoglobin: string;
  sex: UpperGiBleedInput["sex"] | "";
  systolicBloodPressure: string;
  pulse: string;
} & Record<UpperGiBleedCheckField, boolean | undefined>;

export const INITIAL_UPPER_GI_BLEED_FORM: UpperGiBleedFormInput = {
  ageYears: "",
  bunValue: "",
  bunUnit: "bun-mg-dl",
  hemoglobin: "",
  sex: "",
  systolicBloodPressure: "",
  pulse: "",
  melena: undefined,
  syncope: undefined,
  hepaticDisease: undefined,
  cardiacFailure: undefined,
};

const fields: SimpleCalculatorField[] = [
  { kind: "number", name: "ageYears", label: "Idade" },
  { kind: "number", name: "bunValue", label: "BUN ou ureia" },
  { kind: "number", name: "hemoglobin", label: "Hemoglobina" },
  { kind: "number", name: "systolicBloodPressure", label: "PAS" },
  { kind: "number", name: "pulse", label: "Pulso" },
  { kind: "checkbox", name: "melena", label: "Melena" },
  { kind: "checkbox", name: "syncope", label: "Síncope" },
  { kind: "checkbox", name: "hepaticDisease", label: "Doença hepática" },
  { kind: "checkbox", name: "cardiacFailure", label: "Insuficiência cardíaca" },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    options: [
      { value: "male", label: "Homem" },
      { value: "female", label: "Mulher" },
    ],
  },
  {
    kind: "select",
    name: "bunUnit",
    label: "Unidade BUN/ureia",
    options: ["bun-mg-dl", "urea-mg-dl", "urea-mmol-l"].map((value) => ({ value, label: value })),
  },
];

export function parseUpperGiBleedForm(input: UpperGiBleedFormInput) {
  return parseSchemaForm(input, fields, upperGiBleedInputSchema, {
    mapInput: (values) => ({
      ...values,
      bun: { value: values["bunValue"], unit: values["bunUnit"] },
    }),
    fieldPaths: Object.fromEntries([
      ["bun.value", "bunValue"],
      ["bun.unit", "bunUnit"],
    ]),
  });
}

export function buildUpperGiBleedInput(input: UpperGiBleedFormInput): UpperGiBleedInput | null {
  return parseUpperGiBleedForm(input).input;
}
