import { parseFiniteNumber } from "@pluma/medcalc-core/shared/lib/numbers";
import type { SimpleCalculatorField } from "@pluma/medcalc-presentation";
import type { SimpleFormState } from "@pluma/medcalc-presentation";

const patientConcepts = [
  { key: "ageYears", unit: "anos", fields: ["ageYears"] },
  { key: "sex", fields: ["sex"] },
  { key: "weightKg", unit: "kg", fields: ["weightKg"] },
  { key: "bmi", unit: "kg/m²", fields: ["bmi"] },
  { key: "systolicBp", unit: "mmHg", fields: ["systolicBp", "systolicBpMmHg"] },
  { key: "heartRate", unit: "bpm", fields: ["heartRate", "heartRateBpm"] },
  { key: "spo2", unit: "%", fields: ["oxygenSaturationPercent"] },
  { key: "indexedEgfr", unit: "mL/min/1,73 m²", fields: ["indexedEgfr"] },
  { key: "creatinine", unit: "mg/dL", fields: ["serumCreatinineMgDl", "serumCreatinine"] },
  { key: "bun", unit: "mg/dL", fields: ["bun"] },
  { key: "sodium", unit: "mEq/L", fields: ["sodium", "sodiumMeqL"] },
  { key: "chloride", unit: "mEq/L", fields: ["chloride", "chlorideMeqL"] },
  { key: "bicarbonate", unit: "mEq/L", fields: ["bicarbonate", "bicarbonateMeqL"] },
  { key: "paco2", unit: "mmHg", fields: ["paco2MmHg"] },
  { key: "albumin", unit: "g/dL", fields: ["albumin", "albuminGdl", "serumAlbuminGdl"] },
  { key: "bilirubinTotal", unit: "mg/dL", fields: ["bilirubinMgDl"] },
  { key: "inr", fields: ["inr"] },
  { key: "ast", unit: "U/L", fields: ["astUL"] },
  { key: "alt", unit: "U/L", fields: ["altUL"] },
  { key: "platelets10e9L", unit: "× 10⁹/L", fields: ["platelets10e9L"] },
  { key: "leukocytes10e9L", unit: "×10⁹/L", fields: ["wbc"] },
  { key: "glucose", unit: "mg/dL", fields: ["glucose"] },
  { key: "totalCholesterol", unit: "mg/dL", fields: ["totalCholesterolMgDl"] },
  { key: "triglycerides", unit: "mg/dL", fields: ["triglyceridesMgDl"] },
  { key: "hdlCholesterol", unit: "mg/dL", fields: ["hdlCholesterolMgDl", "hdlMgDl"] },
] as const;

type Concept = { key: (typeof patientConcepts)[number]["key"]; unit?: string | undefined };
const conceptsByField = new Map<string, Concept>(
  patientConcepts.flatMap((concept) => concept.fields.map((name) => [name, concept] as const)),
);

export type PatientInput = Concept & { raw: string };

export type TransferField = { name: string; input: PatientInput };

function readPatientInput(field: SimpleCalculatorField, raw: unknown): PatientInput | undefined {
  const concept = conceptsByField.get(field.name);
  if (!concept || typeof raw !== "string" || raw.trim() === "") return undefined;
  if (concept.key === "sex") {
    if (
      field.kind === "select" &&
      (raw === "male" || raw === "female") &&
      field.options.some((option) => option.value === raw)
    )
      return { key: concept.key, raw };
    return undefined;
  }
  if (
    (field.kind !== "number" && field.kind !== "integer") ||
    field.unitBy ||
    field.unit !== concept.unit
  )
    return undefined;
  const value = parseFiniteNumber(raw);
  if (
    value === null ||
    (field.kind === "integer" && !Number.isInteger(value)) ||
    (field.min !== undefined && value < field.min) ||
    (field.max !== undefined && value > field.max)
  )
    return undefined;
  return { key: concept.key, raw, unit: field.unit };
}

export function collectPatientInputs(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
): PatientInput[] {
  return fields.flatMap((field) => {
    const input = readPatientInput(field, form[field.name]);
    return input ? [input] : [];
  });
}

function matchTransferField(
  form: SimpleFormState,
  field: SimpleCalculatorField,
  input: PatientInput | undefined,
) {
  if (!input || (form[field.name] !== undefined && form[field.name] !== "")) return undefined;
  const accepted = readPatientInput(field, input.raw);
  if (accepted?.key !== input.key || accepted.unit !== input.unit) return undefined;
  const { name, label } = field;
  const value =
    field.kind === "select"
      ? (field.options.find((option) => option.value === input.raw)?.label ?? input.raw)
      : input.raw;
  return { name, label, input, displayValue: input.unit ? `${value} ${input.unit}` : value };
}

export function reviewPatientTransfer(
  fields: readonly SimpleCalculatorField[],
  inputs: readonly PatientInput[],
) {
  return fields.flatMap((field) => {
    const key = conceptsByField.get(field.name)?.key;
    const match = matchTransferField(
      {},
      field,
      inputs.find((input) => input.key === key),
    );
    return match ? [match] : [];
  });
}

export function applyPatientTransfer(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
  reviewed: readonly TransferField[],
) {
  const applied = fields.flatMap((field) => {
    const input = reviewed.find((entry) => entry.name === field.name)?.input;
    const match = matchTransferField(form, field, input);
    return match ? [match] : [];
  });
  return {
    updates: Object.fromEntries(applied.map(({ name, input }) => [name, input.raw])),
    appliedFields: applied.map(({ label, displayValue }) => ({ label, displayValue })),
  };
}
