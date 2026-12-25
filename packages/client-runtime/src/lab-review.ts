import {
  ApproveLabExtractionInput,
  labReviewNeedsPartialAcknowledgement,
  type LabReviewNoticeKind,
  type LabExtractionProposal,
  type LabValue,
  type OcrExtractionResult,
} from "@pluma/contracts/ai/ocr";
import {
  formatLabValue,
  labUnitCompatible,
  labValueKind,
  parseLabValue,
} from "@pluma/contracts/clinical/lab-measurement";
import { Schema } from "effect";

export { labAnalyteLabel } from "@pluma/contracts/clinical/lab-measurement";

export function labValueLabel(value: typeof LabValue.Type, unit: string | null) {
  const text = formatLabValue(value, (number) =>
    number.toLocaleString("pt-BR", { maximumSignificantDigits: 21 }),
  );
  return unit ? text + " " + unit : text;
}
export function labCollectionDateLabel(date: string) {
  return date.length === 10
    ? `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
    : new Date(date).toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

/**
 * Whether a numeric result falls outside the reference range printed on the
 * report (OCR source). Only unambiguous range spellings are read — "70 a 99",
 * "70-99", "< 100", "até 200", "> 40", "acima de 40" — anything else returns
 * null so the UI never invents an abnormal flag without a range.
 */
export function labOutsideReferenceRange(
  value: typeof LabValue.Type,
  referenceRange: string | null | undefined,
): boolean | null {
  if (!referenceRange || typeof value !== "number") return null;
  const text = referenceRange
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .trim();
  const number = String.raw`\d+(?:[.,]\d+)?`;
  const parse = (raw: string) => Number(raw.replace(",", "."));
  const between = new RegExp(`^(${number})\\s*(?:a|-|–|—|ate)\\s*(${number})\\b`, "u").exec(text);
  if (between?.[1] && between[2]) {
    const low = parse(between[1]);
    const high = parse(between[2]);
    if (low > high) return null;
    return value < low || value > high;
  }
  const upper = new RegExp(`^(?:<|<=|≤|ate|abaixo de|maximo de?)\\s*(${number})\\b`, "u").exec(
    text,
  );
  if (upper?.[1]) return value > parse(upper[1]);
  const lower = new RegExp(`^(?:>|>=|≥|acima de|minimo de?)\\s*(${number})\\b`, "u").exec(text);
  if (lower?.[1]) return value < parse(lower[1]);
  return null;
}

export function reviewRows(proposal: typeof LabExtractionProposal.Type) {
  return proposal.rows.map((source) => ({
    source,
    included: false,
    value: formatLabValue(source.value, (n) =>
      n.toLocaleString("pt-BR", { useGrouping: false, maximumSignificantDigits: 21 }),
    ),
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

export const labNoticeLabels: Record<LabReviewNoticeKind, string> = {
  prior_or_reference: "Anterior ou referência",
  ambiguous_result: "Resultado sem associação segura",
  unsupported_label: "Rótulo não reconhecido",
  long_line: "Linha longa demais",
  candidate_limit: "Limite de resultados atingido",
  blank_page: "Página sem texto",
  collection_unresolved: "Data de coleta não resolvida",
};
export function labReviewNotices(proposal: typeof LabExtractionProposal.Type) {
  return proposal.reviewSummary.notices.map(
    (n) =>
      "Página " +
      n.page +
      (n.line ? " · linha " + n.line : "") +
      " · " +
      labNoticeLabels[n.kind] +
      (n.excerpt ? " · " + n.excerpt : ""),
  );
}
export function labApproval(
  rows: readonly LabReviewRow[],
  proposal: typeof LabExtractionProposal.Type,
  partialReviewAcknowledged = false,
) {
  if (labReviewNeedsPartialAcknowledgement(proposal.reviewSummary) && !partialReviewAcknowledged)
    return null;
  const reviewed = rows
    .filter(({ included }) => included)
    .map((row) => ({
      id: row.source.id,
      value: parseLabValue(row.value, labValueKind(row.source.value)),
      analyte: row.source.analyte,
      unit: row.unit.trim() || null,
      collectionDate: row.collectionDate.trim().replace(/^(\d{2})\/(\d{2})\/(\d{4})$/u, "$3-$2-$1"),
    }));
  if (
    reviewed.some(
      ({ analyte, value, unit }) => value === null || !labUnitCompatible(analyte, value, unit),
    )
  )
    return null;
  const input = Schema.decodeUnknownResult(ApproveLabExtractionInput)({
    approved: true,
    expectedRevision: proposal.revision,
    ...(partialReviewAcknowledged && { partialReviewAcknowledged: true }),
    rows: reviewed.map(({ id, value, unit, collectionDate }) => ({
      id,
      value,
      unit,
      collectionDate,
    })),
  });
  return input._tag === "Success" ? input.success : null;
}

export function ocrReportText(report: typeof OcrExtractionResult.Type) {
  return report.pages
    .map(({ text }) => text.trim())
    .join("\n\n")
    .trim();
}
