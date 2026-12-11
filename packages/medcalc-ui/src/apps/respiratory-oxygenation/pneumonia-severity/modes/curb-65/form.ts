import { Schema } from "effect";
import {
  readFormNumber,
  readFormYesNo,
  readRequiredFormNumbers,
  type SimpleCalculatorField,
  type SimpleFormState,
} from "@pluma/medcalc-presentation";
import type { FormInputResult } from "@pluma/medcalc-presentation";
import { parseSchemaForm } from "@pluma/medcalc-presentation";

import {
  curb65InputSchema,
  type Curb65Input,
} from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/schema";

export type Curb65YesNoValue = "" | "yes" | "no";

export interface Curb65FormInput extends SimpleFormState {
  mode: Curb65Input["mode"];
  confusion: Curb65YesNoValue;
  respiratoryRate: string;
  systolicBloodPressure: string;
  diastolicBloodPressure: string;
  ageYears: string;
  ureaValue: string;
  ureaUnit: NonNullable<Curb65Input["urea"]>["unit"];
}

export const INITIAL_FORM_INPUT: Curb65FormInput = {
  mode: "curb-65",
  confusion: "",
  respiratoryRate: "",
  systolicBloodPressure: "",
  diastolicBloodPressure: "",
  ageYears: "",
  ureaValue: "",
  ureaUnit: "mmol-l",
};

const requiredNumberFields = [
  "respiratoryRate",
  "systolicBloodPressure",
  "diastolicBloodPressure",
  "ageYears",
] as const;

export function createCurb65Form(mode: Curb65Input["mode"]): Curb65FormInput {
  return { ...INITIAL_FORM_INPUT, mode };
}

export function buildClinicalInput(input: Curb65FormInput): Curb65Input | null {
  const hasConfusion = readFormYesNo(input, "confusion");
  const numericValues = readRequiredFormNumbers(input, requiredNumberFields);
  if (hasConfusion === null || numericValues === null) {
    return null;
  }

  const ureaValue = readFormNumber(input, "ureaValue");

  return {
    mode: input.mode,
    confusion: hasConfusion,
    ...numericValues,
    urea:
      input.mode === "curb-65" && ureaValue !== null
        ? { value: ureaValue, unit: input.ureaUnit }
        : undefined,
  };
}

const fieldLabels: Record<string, string> = {
  confusion: "Confusão",
  respiratoryRate: "Frequência respiratória",
  systolicBloodPressure: "PAS",
  diastolicBloodPressure: "PAD",
  ageYears: "Idade",
  ureaValue: "Ureia ou BUN",
  ureaUnit: "Unidade da ureia",
};

export function parseCurb65Form(form: Curb65FormInput): FormInputResult<Curb65Input> {
  const fields: SimpleCalculatorField[] = [
    { kind: "yes-no", name: "confusion", label: "Confusão" },
    ...requiredNumberFields.map((name): SimpleCalculatorField => ({
      kind: name === "ageYears" ? "integer" : "number",
      name,
      label: fieldLabels[name] ?? name,
    })),
  ];
  if (form.mode === "curb-65") {
    fields.push(
      { kind: "number", name: "ureaValue", label: "Ureia ou BUN" },
      {
        kind: "select",
        name: "ureaUnit",
        label: "Unidade da ureia",
        options: Schema.required(curb65InputSchema.fields.urea).fields.unit.literals.map(
          (value) => ({ value, label: value }),
        ),
      },
    );
  }
  return parseSchemaForm(form, fields, curb65InputSchema, {
    mapInput: (values) => ({
      mode: form.mode,
      confusion: values["confusion"],
      ...Object.fromEntries(requiredNumberFields.map((name) => [name, values[name]])),
      urea:
        form.mode === "curb-65"
          ? { value: values["ureaValue"], unit: values["ureaUnit"] }
          : undefined,
    }),
    fieldPaths: Object.fromEntries([
      ["urea.value", "ureaValue"],
      ["urea.unit", "ureaUnit"],
      ["urea", "ureaValue"],
    ]),
  });
}
