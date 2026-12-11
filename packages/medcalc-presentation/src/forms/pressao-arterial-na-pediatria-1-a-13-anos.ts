import { Option, Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import type { FormInputResult } from "../index";
import { parseSchemaForm } from "../index";
import { readFormString } from "../index";

import {
  pediatricBloodPressureInputSchema,
  type PediatricBloodPressureInput,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/pressao-arterial-na-pediatria-1-a-13-anos/schema";

const [childSchema, adolescentSchema] = pediatricBloodPressureInputSchema.members;
const ageInputSchema = Schema.Struct({
  ageYears: Schema.Union([childSchema.fields.ageYears, adolescentSchema.fields.ageYears]),
});

export function parseAgeInput(ageText: string) {
  const parsed = parseSchemaForm({ ageYears: ageText }, ageFields, ageInputSchema);
  if (
    parsed.status === "invalid" &&
    !parsed.issues?.some((issue) =>
      ["required", "incomplete_input", "invalid_input"].includes(issue.code),
    )
  ) {
    return {
      ...parsed,
      fieldErrors: {
        ...parsed.fieldErrors,
        ageYears: "Idade: informe uma idade inteira entre 1 e 13 anos.",
      },
    };
  }
  return parsed;
}

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "systolicMmHg",
    label: "PAS medida",
    unit: "mmHg",
    min: 40,
    max: 260,
    step: 1,
    placeholder: "112",
  },
  {
    kind: "number",
    name: "diastolicMmHg",
    label: "PAD medida",
    unit: "mmHg",
    min: 20,
    max: 180,
    step: 1,
    placeholder: "75",
  },
  {
    kind: "number",
    name: "systolicP90MmHg",
    label: "PAS P90 da tabela",
    unit: "mmHg",
    min: 40,
    max: 220,
    step: 1,
    placeholder: "108",
    helper: "Use a linha DBHA 2025/AAP correta; obrigatório de 1 a 12 anos, não usado aos 13.",
  },
  {
    kind: "number",
    name: "systolicP95MmHg",
    label: "PAS P95 da tabela",
    unit: "mmHg",
    min: 40,
    max: 240,
    step: 1,
    placeholder: "112",
    helper: "Use a linha DBHA 2025/AAP correta; obrigatório de 1 a 12 anos, não usado aos 13.",
  },
  {
    kind: "number",
    name: "diastolicP90MmHg",
    label: "PAD P90 da tabela",
    unit: "mmHg",
    min: 20,
    max: 160,
    step: 1,
    placeholder: "70",
    helper: "Use a linha DBHA 2025/AAP correta; obrigatório de 1 a 12 anos, não usado aos 13.",
  },
  {
    kind: "number",
    name: "diastolicP95MmHg",
    label: "PAD P95 da tabela",
    unit: "mmHg",
    min: 20,
    max: 170,
    step: 1,
    placeholder: "74",
    helper: "Use a linha DBHA 2025/AAP correta; obrigatório de 1 a 12 anos, não usado aos 13.",
  },
];

const measuredFields = fields.filter(
  (field) => field.name === "systolicMmHg" || field.name === "diastolicMmHg",
);
const childFields = fields;
const ageFields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    unit: "anos",
    min: 1,
    max: 13,
    helper: "Informe a idade completa de 1 a 13 anos.",
    clearFieldsOnChange: fields.map(({ name }) => name),
  },
];

export const patientFields = [...ageFields, ...fields];

export function fieldsForAge(ageYears: number): SimpleCalculatorField[] {
  return ageYears === 13 ? measuredFields : childFields;
}

export function buildInput(
  form: SimpleFormState,
  ageYears: number,
): PediatricBloodPressureInput | null {
  return parseInput(form, ageYears).input;
}

export function parseInput(
  form: SimpleFormState,
  ageYears: number,
): FormInputResult<PediatricBloodPressureInput> {
  const schema = pediatricBloodPressureInputSchema.members.find((branch) =>
    Option.isSome(Schema.decodeUnknownOption(branch.fields.ageYears)(ageYears)),
  );
  if (!schema) {
    const age = parseAgeInput(String(ageYears));
    return {
      ...age,
      status: age.status === "incomplete" ? "incomplete" : "invalid",
      input: null,
    };
  }
  return parseSchemaForm<PediatricBloodPressureInput>(form, fieldsForAge(ageYears), schema, {
    context: { ageYears },
  });
}

export function parsePatientInput(
  form: SimpleFormState,
): FormInputResult<PediatricBloodPressureInput> {
  const age = parseAgeInput(readFormString(form, "ageYears"));
  if (!age.input) return { ...age, input: null, activeFieldNames: ["ageYears"] };

  const { ageYears } = age.input;
  return {
    ...parseInput(form, ageYears),
    activeFieldNames: ["ageYears", ...fieldsForAge(ageYears).map(({ name }) => name)],
  };
}
