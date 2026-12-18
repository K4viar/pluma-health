import {
  ApproveLabExtractionInput,
  type LabExtractionProposal,
  type LabValue,
  type OcrExtractionResult,
  OcrLabAnalyte,
  ocrLabAnalyteLabels,
} from "@pluma/contracts/ai/ocr";
import { Schema } from "effect";

export const absoluteRenalAnalytes = [
  ["creatinine_clearance", "Depuração de creatinina (ClCr)"],
  ["absolute_gfr", "TFG absoluta"],
] as const;

export const lipidAnalytes = [
  ["total_cholesterol", "Colesterol total"],
  ["ldl", "Colesterol LDL"],
  ["hdl", "Colesterol HDL"],
  ["triglycerides", "Triglicerídeos"],
] as const;

const knownAnalyte = Schema.is(OcrLabAnalyte);

export function labAnalyteLabel(analyte: string) {
  return knownAnalyte(analyte)
    ? ocrLabAnalyteLabels[analyte]
    : (absoluteRenalAnalytes.find(([key]) => key === analyte)?.[1] ??
        lipidAnalytes.find(([key]) => key === analyte)?.[1] ??
        analyte);
}

export function labValueText(value: typeof LabValue.Type) {
  return typeof value === "number" ? String(value) : value.text;
}

export function labValueLabel(value: typeof LabValue.Type, unit: string | null) {
  const text =
    typeof value === "number"
      ? value.toLocaleString("pt-BR", { maximumSignificantDigits: 21 })
      : value.text;
  return unit ? `${text} ${unit}` : text;
}

export function labCollectionDateLabel(date: string) {
  return date.length === 10
    ? `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
    : new Date(date).toLocaleString("pt-BR");
}

export function reviewRows(proposal: typeof LabExtractionProposal.Type) {
  return proposal.rows.map((source) => ({
    source,
    included: true,
    value:
      typeof source.value === "number"
        ? source.value.toLocaleString("pt-BR", { useGrouping: false, maximumSignificantDigits: 21 })
        : source.value.text,
    unit: source.unit ?? "",
    collectionDate: source.collectionDate ? labCollectionDateLabel(source.collectionDate) : "",
  }));
}
export type LabReviewRow = ReturnType<typeof reviewRows>[number];

export function editedLabValue(raw: string, qualitative: boolean) {
  const text = raw.trim();
  if (qualitative) return { kind: "qualitative" as const, text };
  return /^\d+(?:[.,]\d+)?$/u.test(text) ? Number(text.replace(",", ".")) : NaN;
}

export function labApproval(rows: readonly LabReviewRow[], expectedRevision: string) {
  const reviewed = rows
    .filter(({ included }) => included)
    .map((row) => ({
      id: row.source.id,
      value: editedLabValue(row.value, typeof row.source.value !== "number"),
      unit: row.unit.trim() || null,
      collectionDate: row.collectionDate.trim().replace(/^(\d{2})\/(\d{2})\/(\d{4})$/u, "$3-$2-$1"),
    }));
  if (reviewed.some(({ value, unit }) => typeof value === "number" && !unit)) return null;
  const input = Schema.decodeUnknownResult(ApproveLabExtractionInput)({
    approved: true,
    expectedRevision,
    rows: reviewed,
  });
  return input._tag === "Success" ? input.success : null;
}

export function ocrReportText(report: typeof OcrExtractionResult.Type) {
  return report.pages
    .map(({ text }) => text.trim())
    .join("\n\n")
    .trim();
}
