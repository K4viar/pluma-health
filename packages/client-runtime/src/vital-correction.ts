import { Schema } from "effect";
import {
  correctVitalSignsInputSchema,
  type VersionedVitalSigns,
} from "@pluma/contracts/clinical-summary";
export const vitalCorrectionFields = [
  ["weightKg", "Peso (kg)"],
  ["heightCm", "Altura (cm)"],
  ["bloodPressure", "Pressão arterial (mmHg)"],
  ["heartRateBpm", "Frequência cardíaca (bpm)"],
  ["respiratoryRateBpm", "Frequência respiratória (irpm)"],
  ["temperatureC", "Temperatura (°C)"],
  ["oxygenSaturationPercent", "Saturação de oxigênio (%)"],
  ["takenAt", "Data e hora da aferição (ISO com fuso, ex.: 2026-08-01T09:00:00-03:00)"],
  ["notes", "Observações"],
] as const;
type VitalField = (typeof vitalCorrectionFields)[number][0];
export type VitalCorrectionDraft = {
  measurement: VersionedVitalSigns;
  requestId: string;
  field: VitalField;
  text: string;
  reason: string;
};
// The edit retains the version the clinician actually saw, even across reconnects.
export function startVitalCorrection(
  measurement: VersionedVitalSigns,
  requestId: string,
): VitalCorrectionDraft {
  return {
    measurement,
    requestId,
    field: "weightKg",
    text: String(measurement.weightKg ?? ""),
    reason: "",
  };
}
export function selectVitalField(
  draft: VitalCorrectionDraft,
  field: VitalField,
): VitalCorrectionDraft {
  return { ...draft, field, text: String(draft.measurement[field] ?? "") };
}
export function vitalCorrectionCommand({
  field,
  text,
  reason,
  measurement,
  requestId,
}: VitalCorrectionDraft) {
  const raw = text.trim();
  const value =
    field === "takenAt" || field === "bloodPressure" || field === "notes"
      ? raw
      : raw === ""
        ? null
        : /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/u.test(raw)
          ? Number(raw.replace(",", "."))
          : NaN;
  const parsed = Schema.decodeUnknownResult(correctVitalSignsInputSchema)({
    requestId,
    expectedRevision: measurement.revision,
    reason: reason.trim(),
    [field]: value,
  });
  if (parsed._tag === "Failure")
    throw new Error(
      "Confira o valor, a unidade e o motivo (5 a 500 caracteres). Datas exigem hora e fuso.",
    );
  if ((measurement[field] ?? null) === value)
    throw new Error("O valor informado não difere do atual.");
  return parsed.success;
}
