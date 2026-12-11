import { Option, Schema, SchemaAST } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { ACID_BASE_INSTRUMENTS } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/instruments";
import type { FormInputResult } from "../index";
import {
  acidBaseElectrolytesInputSchema,
  type AcidBaseElectrolytesInput,
  type AcidBaseLaboratoryInput,
  type AcidBaseMode,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/schema";

const fields: Record<keyof AcidBaseLaboratoryInput, SimpleCalculatorField> = {
  isAdult: { kind: "yes-no", name: "isAdult", label: "Paciente adulto" },
  sodium: { kind: "number", name: "sodium", label: "Sódio", unit: "mEq/L" },
  glucose: { kind: "number", name: "glucose", label: "Glicose", unit: "mg/dL" },
  bun: {
    kind: "number",
    name: "bun",
    label: "Nitrogênio ureico (BUN)",
    unit: "mg/dL",
    helper: "Informe BUN; este campo não recebe ureia.",
  },
  chloride: { kind: "number", name: "chloride", label: "Cloreto", unit: "mEq/L" },
  bicarbonate: { kind: "number", name: "bicarbonate", label: "Bicarbonato", unit: "mEq/L" },
  albumin: { kind: "number", name: "albumin", label: "Albumina", unit: "g/dL" },
  totalCalcium: { kind: "number", name: "totalCalcium", label: "Cálcio total", unit: "mg/dL" },
  weightKg: { kind: "number", name: "weightKg", label: "Peso", unit: "kg" },
  targetSodium: { kind: "number", name: "targetSodium", label: "Sódio alvo", unit: "mEq/L" },
  totalBodyWater: {
    kind: "select",
    name: "totalBodyWater",
    label: "Água corporal total",
    options: [
      { value: "adult-male", label: "Adulto homem (0,6)" },
      { value: "adult-female", label: "Adulto mulher (0,5)" },
      { value: "older-male", label: "Homem idoso (0,55)" },
      { value: "older-female", label: "Mulher idosa (0,45)" },
    ],
  },
  serumCreatinine: {
    kind: "number",
    name: "serumCreatinine",
    label: "Creatinina sérica",
    unit: "mg/dL",
  },
  urineCreatinine: {
    kind: "number",
    name: "urineCreatinine",
    label: "Creatinina urinária",
    unit: "mg/dL",
  },
  urineSodium: { kind: "number", name: "urineSodium", label: "Sódio urinário", unit: "mEq/L" },
  serumUrea: {
    kind: "number",
    name: "serumUrea",
    label: "Ureia sérica",
    helper: "Use a mesma unidade da ureia urinária.",
  },
  urineUrea: {
    kind: "number",
    name: "urineUrea",
    label: "Ureia urinária",
    helper: "Use a mesma unidade da ureia sérica.",
  },
  ph: { kind: "number", name: "ph", label: "pH" },
  betaHydroxybutyrate: {
    kind: "number",
    name: "betaHydroxybutyrate",
    label: "Beta-hidroxibutirato",
    unit: "mmol/L",
  },
  urineKetones: {
    kind: "select",
    name: "urineKetones",
    label: "Cetonúria",
    options: [
      { value: "negative", label: "Negativa" },
      { value: "trace", label: "Traços" },
      { value: "small", label: "Pequena (1+)" },
      { value: "moderate", label: "Moderada (2+)" },
      { value: "large", label: "Grande (≥3+)" },
    ],
  },
  knownDiabetes: {
    kind: "yes-no",
    name: "knownDiabetes",
    label: "Diabetes conhecido",
    booleanPolicy: "optional-unknown",
  },
};

export function getAcidBaseFields(mode: AcidBaseMode): SimpleCalculatorField[] {
  const instrument = ACID_BASE_INSTRUMENTS.find((item) => item.selection === mode);
  return (instrument?.fields ?? []).map((name) => {
    const field = fields[name];
    if (name === "albumin" && (mode === "deltaRatio" || mode === "deltaGap"))
      return {
        ...field,
        label: "Albumina (opcional)",
        helper: "Se informada, o delta usa o ânion gap corrigido pela albumina.",
      };
    return field;
  });
}

export function buildAcidBaseElectrolytesInput(
  form: SimpleFormState,
  mode: AcidBaseMode,
): AcidBaseElectrolytesInput | null {
  return parseAcidBaseElectrolytesInput(form, mode).input;
}

export function parseAcidBaseElectrolytesInput(
  form: SimpleFormState,
  mode: AcidBaseMode,
): FormInputResult<AcidBaseElectrolytesInput> {
  const selectedFields = getAcidBaseFields(mode);
  const branch = acidBaseElectrolytesInputSchema.members.find((option) =>
    Option.isSome(Schema.decodeUnknownOption(option.fields.mode)(mode)),
  );
  if (!branch)
    return parseSchemaForm(form, selectedFields, acidBaseElectrolytesInputSchema, {
      context: { mode },
    });
  const optionalFields = selectedFields
    .filter((field) => {
      const branchFields: Schema.Struct.Fields = branch.fields;
      const definition = branchFields[field.name];
      return definition && SchemaAST.isOptional(definition.ast);
    })
    .map((field) => field.name);
  const parsed = parseSchemaForm<AcidBaseElectrolytesInput>(form, selectedFields, branch, {
    optionalFields,
    context: { mode },
  });
  const hasValue = selectedFields.some((field) => {
    const raw = form[field.name];
    return raw !== undefined && (typeof raw !== "string" || raw.trim() !== "");
  });
  return parsed.input && !hasValue ? { ...parsed, input: null, status: "incomplete" } : parsed;
}
