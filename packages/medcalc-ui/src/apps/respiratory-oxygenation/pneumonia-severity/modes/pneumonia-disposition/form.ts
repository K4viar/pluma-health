import type { SimpleCalculatorField } from "@pluma/medcalc-presentation";
import { parseSchemaForm } from "@pluma/medcalc-presentation";

import {
  pneumoniaDispositionInputSchema,
  type PneumoniaDispositionInput,
} from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/pneumonia-disposition/schema";

type CheckField =
  | "nursingHomeResident"
  | "neoplasticDisease"
  | "liverDisease"
  | "congestiveHeartFailure"
  | "cerebrovascularDisease"
  | "renalDisease"
  | "alteredMentalStatus"
  | "pleuralEffusion";

type NumericField =
  | "respiratoryRate"
  | "systolicBloodPressure"
  | "temperatureC"
  | "pulse"
  | "arterialPh"
  | "sodium"
  | "glucose"
  | "hematocrit";

export type PneumoniaDispositionFormInput = Record<CheckField, boolean | undefined> & {
  ageYears: string;
  sex: PneumoniaDispositionInput["sex"] | "";
  respiratoryRate: string;
  systolicBloodPressure: string;
  temperatureC: string;
  pulse: string;
  arterialPh: string;
  bunValue: string;
  bunUnit: PneumoniaDispositionInput["bun"]["unit"];
  sodium: string;
  glucose: string;
  hematocrit: string;
  oxygenationValue: string;
  oxygenationUnit: PneumoniaDispositionInput["oxygenation"]["unit"];
};

export type PneumoniaDispositionCheckField = CheckField;

export type PneumoniaDispositionNumericField = NumericField;

const fields: SimpleCalculatorField[] = [
  { kind: "number", name: "ageYears", label: "Idade" },
  { kind: "number", name: "respiratoryRate", label: "FR" },
  { kind: "number", name: "systolicBloodPressure", label: "PAS" },
  { kind: "number", name: "temperatureC", label: "Temperatura" },
  { kind: "number", name: "pulse", label: "Pulso" },
  { kind: "number", name: "arterialPh", label: "pH arterial" },
  { kind: "number", name: "bunValue", label: "BUN ou ureia" },
  { kind: "number", name: "sodium", label: "Sódio" },
  { kind: "number", name: "glucose", label: "Glicose" },
  { kind: "number", name: "hematocrit", label: "Hematócrito" },
  { kind: "number", name: "oxygenationValue", label: "Oxigenação" },
  { kind: "checkbox", name: "nursingHomeResident", label: "Residente de instituição" },
  { kind: "checkbox", name: "neoplasticDisease", label: "Doença neoplásica" },
  { kind: "checkbox", name: "liverDisease", label: "Doença hepática" },
  { kind: "checkbox", name: "congestiveHeartFailure", label: "Insuficiência cardíaca" },
  { kind: "checkbox", name: "cerebrovascularDisease", label: "Doença cerebrovascular" },
  { kind: "checkbox", name: "renalDisease", label: "Doença renal" },
  { kind: "checkbox", name: "alteredMentalStatus", label: "Estado mental alterado" },
  { kind: "checkbox", name: "pleuralEffusion", label: "Derrame pleural" },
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
  {
    kind: "select",
    name: "oxygenationUnit",
    label: "Tipo de oxigenação",
    options: ["pao2-mm-hg", "spo2-percent"].map((value) => ({ value, label: value })),
  },
];

export function parsePneumoniaDispositionForm(input: PneumoniaDispositionFormInput) {
  return parseSchemaForm(input, fields, pneumoniaDispositionInputSchema, {
    mapInput: (values) => ({
      ...values,
      bun: { value: values["bunValue"], unit: values["bunUnit"] },
      oxygenation: { value: values["oxygenationValue"], unit: values["oxygenationUnit"] },
    }),
    fieldPaths: Object.fromEntries([
      ["bun.value", "bunValue"],
      ["bun.unit", "bunUnit"],
      ["oxygenation.value", "oxygenationValue"],
      ["oxygenation.unit", "oxygenationUnit"],
    ]),
  });
}

export function buildPneumoniaDispositionInput(
  input: PneumoniaDispositionFormInput,
): PneumoniaDispositionInput | null {
  return parsePneumoniaDispositionForm(input).input;
}
