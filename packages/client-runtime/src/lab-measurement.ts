import { Schema } from "effect";
import { calendarDateSchema } from "@pluma/contracts/shared";
import {
  formatLabValue,
  decimalLabText,
  labAnalyteDefinition,
  labAnalyteLabel,
  labUnitCompatible,
  labValueKind,
  normalizeLabAnalyte,
  normalizeLabUnit,
  parseLabValue,
  type LabCensorOperator,
  type LabValueKind,
} from "@pluma/contracts/clinical/lab-measurement";
import type { EncounterLabResult } from "@pluma/contracts/realtime/encounter-api";
import {
  clinicLocalDateTime,
  localCalendarDay,
  parseClinicDateTime,
} from "@pluma/shared/agenda-calendar";

export const valueKinds = [
  ["numeric", "Numérico"],
  ["censored", "Limite (<, ≤, >, ≥)"],
  ["qualitative", "Qualitativo"],
] as const;
export const censorOperators = [
  ["<", "<"],
  ["≤", "≤"],
  [">", ">"],
  ["≥", "≥"],
] as const;
export const dateKinds = [
  ["date", "Somente data"],
  ["datetime", "Data e hora (São Paulo)"],
] as const;
export const manualLabPresets = [
  "creatinine",
  "egfr",
  "creatinine_clearance",
  "absolute_gfr",
  "urea",
  "potassium",
  "sodium",
  "hba1c",
  "hemoglobin",
  "glucose",
  "tsh",
  "inr",
  "total_cholesterol",
  "ldl",
  "hdl",
  "triglycerides",
].map((key) => {
  const def = labAnalyteDefinition(key)!;
  return { label: def.label, unit: def.units[0] ?? "" };
});

type DateKind = (typeof dateKinds)[number][0];
export type LabForm = {
  analyte: string;
  kind: LabValueKind;
  value: string;
  operator: typeof LabCensorOperator.Type;
  unit: string;
  noUnit: boolean;
  dateKind: DateKind;
  measuredAt: string;
};
export function manualLabForm(lab?: typeof EncounterLabResult.Type | null): LabForm {
  const value = lab?.value;
  const censored = typeof value === "object" && value.kind === "censored" ? value : null;
  const date = lab?.measuredAt ?? localCalendarDay(new Date());
  return {
    analyte: lab ? labAnalyteLabel(lab.analyte) : "",
    kind: value === undefined ? "numeric" : labValueKind(value),
    value: censored
      ? decimalLabText(censored.threshold)
      : value === undefined
        ? ""
        : formatLabValue(value, decimalLabText),
    operator: censored?.operator ?? "<",
    unit: lab?.unit ?? "",
    noUnit: lab?.unit === null,
    dateKind: date.length === 10 ? "date" : "datetime",
    measuredAt: date.length === 10 ? date : clinicLocalDateTime(new Date(date)).slice(0, 16),
  };
}
export const needsUnitChoice = (form: LabForm) =>
  !form.unit.trim() && form.kind !== "qualitative" && !labAnalyteDefinition(form.analyte);
export function selectLabDateKind(form: LabForm, dateKind: DateKind): Partial<LabForm> {
  // Never silently invent midnight or a time of collection.
  return { dateKind, measuredAt: dateKind === "date" ? form.measuredAt.slice(0, 10) : "" };
}
export function readLabForm(form: LabForm, original?: typeof EncounterLabResult.Type) {
  const analyte = normalizeLabAnalyte(form.analyte);
  const unit = normalizeLabUnit(form.unit);
  const value = parseLabValue(
    (form.kind === "censored" ? form.operator : "") + form.value,
    form.kind,
  );
  const originalForm = original && manualLabForm(original);
  const measuredAt =
    original &&
    originalForm &&
    form.dateKind === originalForm.dateKind &&
    form.measuredAt === originalForm.measuredAt
      ? original.measuredAt
      : form.dateKind === "date"
        ? Schema.is(calendarDateSchema)(form.measuredAt) && form.measuredAt
        : parseClinicDateTime(form.measuredAt)?.toISOString();
  if (
    !analyte ||
    value === null ||
    !measuredAt ||
    !labUnitCompatible(analyte, value, unit) ||
    (needsUnitChoice(form) && !form.noUnit)
  )
    return null;
  return { analyte, value, unit, measuredAt };
}
export function labFormChanges(form: LabForm, original: typeof EncounterLabResult.Type) {
  const parsed = readLabForm(form, original);
  if (!parsed) return null;
  const old = manualLabForm(original);
  const changed = {
    ...(parsed.analyte !== normalizeLabAnalyte(original.analyte) && { analyte: parsed.analyte }),
    ...(form.kind !== old.kind ||
    form.value !== old.value ||
    (form.kind === "censored" && form.operator !== old.operator)
      ? { value: parsed.value }
      : {}),
    ...(parsed.unit !== normalizeLabUnit(original.unit) && { unit: parsed.unit }),
    ...(parsed.measuredAt !== original.measuredAt && { measuredAt: parsed.measuredAt }),
  };
  return Object.keys(changed).length ? changed : null;
}
