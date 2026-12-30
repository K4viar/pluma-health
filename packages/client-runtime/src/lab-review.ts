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
  normalizeLabUnit,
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

const numberPrefix = /^\d+(?:[.,]\d+)?/u;
const intervalSeparator = /^(?:a|[-–—]|at[eé])[ \t]*/iu;
const strictLimitOperator =
  /^(<=|>=|[<>≤≥]|at[eé]|abaixo de|acima de|m[áa]ximo de|m[íi]nimo de)[ \t]*/iu;
const extendedLimitOperator =
  /^(<=|>=|[<>≤≥]|at[eé]|abaixo de|acima de|m[áa]ximo de|m[íi]nimo de|inferior a|menor que|superior a|maior que)[ \t]*/iu;

function referenceNumber(text: string) {
  return Number(text.replace(",", "."));
}

function consumeReferenceNumber(text: string): { raw: string; rest: string } | null {
  const match = numberPrefix.exec(text);
  if (!match) return null;
  const rest = text.slice(match[0].length);
  if (rest.startsWith(".") || rest.startsWith(",")) return null;
  return { raw: match[0], rest };
}

function parseReferenceExpression(
  text: string,
  allowRelativeWords: boolean,
): { isInterval: boolean; first: string; last: string; suffix: string } | null {
  const firstNumber = consumeReferenceNumber(text);
  if (firstNumber) {
    const afterFirst = firstNumber.rest.trimStart();
    const separator = intervalSeparator.exec(afterFirst);
    if (!separator) return null;
    const secondNumber = consumeReferenceNumber(afterFirst.slice(separator[0].length));
    if (!secondNumber) return null;
    return {
      isInterval: true,
      first: firstNumber.raw,
      last: secondNumber.raw,
      suffix: secondNumber.rest.trim(),
    };
  }
  const opMatch = (allowRelativeWords ? extendedLimitOperator : strictLimitOperator).exec(text);
  if (!opMatch?.[1]) return null;
  const boundNumber = consumeReferenceNumber(text.slice(opMatch[0].length));
  if (!boundNumber) return null;
  return {
    isInterval: false,
    first: opMatch[1],
    last: boundNumber.raw,
    suffix: boundNumber.rest.trim(),
  };
}

export interface ParsedLabReferenceRange {
  readonly low: number | null;
  readonly high: number | null;
  readonly lowInclusive: boolean;
  readonly highInclusive: boolean;
}

export function parseLabReferenceBounds(
  referenceRange: string | null | undefined,
  resultUnit: string | null | undefined,
  options?: { readonly allowRelativeWords?: boolean },
): ParsedLabReferenceRange | null {
  if (!referenceRange) return null;
  const text = referenceRange.trim();
  if (!text || /[;:\r\n]/u.test(text)) return null;
  const parsed = parseReferenceExpression(text, options?.allowRelativeWords === true);
  if (!parsed) return null;
  const { isInterval, first, last, suffix } = parsed;
  if (suffix && (!resultUnit || normalizeLabUnit(suffix) !== normalizeLabUnit(resultUnit)))
    return null;
  const bound = referenceNumber(last);
  if (!Number.isFinite(bound)) return null;
  if (isInterval) {
    const low = referenceNumber(first);
    if (!Number.isFinite(low) || low > bound) return null;
    return { low, high: bound, lowInclusive: true, highInclusive: true };
  }
  switch (first.toLocaleLowerCase("pt-BR")) {
    case "<":
    case "abaixo de":
    case "inferior a":
    case "menor que":
      return { low: null, high: bound, lowInclusive: true, highInclusive: false };
    case ">":
    case "acima de":
    case "superior a":
    case "maior que":
      return { low: bound, high: null, lowInclusive: false, highInclusive: true };
    case "<=":
    case "≤":
    case "até":
    case "ate":
    case "máximo de":
    case "maximo de":
      return { low: null, high: bound, lowInclusive: true, highInclusive: true };
    default:
      return { low: bound, high: null, lowInclusive: true, highInclusive: true };
  }
}

/** Compare only a complete, unambiguous printed interval in the result's units. */
export function labOutsideReferenceRange(
  value: unknown,
  referenceRange: string | null | undefined,
  resultUnit: string | null,
): boolean | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const bounds = parseLabReferenceBounds(referenceRange, resultUnit);
  if (!bounds) return null;
  if (bounds.low !== null && (bounds.lowInclusive ? value < bounds.low : value <= bounds.low))
    return true;
  if (bounds.high !== null && (bounds.highInclusive ? value > bounds.high : value >= bounds.high))
    return true;
  return false;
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
