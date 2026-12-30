import { Schema } from "effect";
import { EvidenceRef } from "../primitives/provenance";
import { UuidString } from "../schema";
import { calendarDateSchema, isoDateTimeSchema } from "../shared";
import { LabValue, OcrLabAnalyte } from "../clinical/lab-measurement";
export { LabValue, OcrLabAnalyte, ocrLabAnalyteLabels } from "../clinical/lab-measurement";

export const ocrMaxBytes = 10 * 1024 * 1024;

const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const base64Body = /^[A-Za-z0-9+/]+$/u;

/**
 * Decoded byte count for canonical base64, or undefined when the value is
 * not canonical. Validating in place avoids re-encoding a multi-megabyte
 * upload just to compare it with the original string, and avoids repeated
 * group quantifiers that hit regex backtracking limits on multi-MB inputs.
 */
export function canonicalBase64DecodedBytes(value: string): number | undefined {
  if (!value.length || value.length % 4 !== 0) return undefined;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const body = padding ? value.slice(0, -padding) : value;
  if (!body.length || !base64Body.test(body)) return undefined;
  if (padding) {
    // Unused trailing bits must be zero in canonical encoding.
    const last = base64Alphabet.indexOf(body[body.length - 1] ?? "");
    if (last < 0 || last % (padding === 2 ? 16 : 4) !== 0) return undefined;
  }
  return (value.length / 4) * 3 - padding;
}
export const ocrMediaTypes = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
export const OcrMediaType = Schema.Literals(ocrMediaTypes);

const page = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }));
const excerpt = Schema.NonEmptyString.check(Schema.isMaxLength(1000));

export const OcrExtractionResult = Schema.Struct({
  pages: Schema.NonEmptyArray(
    Schema.Struct({
      page,
      text: Schema.String.check(Schema.isMaxLength(32_000)),
      blocks: Schema.Array(excerpt).check(Schema.isMaxLength(500)),
    }),
  ).check(Schema.isMaxLength(10)),
}).check(Schema.makeFilter(({ pages }) => pages.every((item, index) => item.page === index + 1)));

const labText = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120));

const ocrEvidence = EvidenceRef.pipe(
  Schema.fieldsAssign({ sourceKind: Schema.Literal("lab_result"), page, excerpt }),
);

const reviewedFields = {
  value: LabValue,
  unit: Schema.NullOr(labText),
  collectionDate: Schema.NullOr(calendarDateSchema),
};

export const labReviewNoticeKinds = [
  "prior_or_reference",
  "ambiguous_result",
  "unsupported_label",
  "long_line",
  "candidate_limit",
  "blank_page",
  "collection_unresolved",
] as const;
const noticeKind = Schema.Literals(labReviewNoticeKinds);
export type LabReviewNoticeKind = typeof noticeKind.Type;
const count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 320_000 }));
const lineNumber = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_001 }));
const reviewCounts = Schema.Struct({
  prior_or_reference: count,
  ambiguous_result: count,
  unsupported_label: count,
  long_line: count,
  candidate_limit: count,
  blank_page: count,
  collection_unresolved: count,
});
export const LabReviewNotice = Schema.Struct({
  kind: noticeKind,
  page,
  line: Schema.NullOr(lineNumber),
  excerpt: Schema.NullOr(excerpt),
});
export const LabExtractionReviewSummary = Schema.Struct({
  currentCandidates: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 80 })),
  counts: reviewCounts,
  notices: Schema.Array(LabReviewNotice).check(Schema.isMaxLength(80)),
  unlistedNotices: count,
}).check(
  Schema.makeFilter(
    ({ counts, notices, unlistedNotices }) =>
      labReviewNoticeKinds.reduce((sum, kind) => sum + counts[kind], 0) ===
        notices.length + unlistedNotices &&
      labReviewNoticeKinds.every(
        (kind) => notices.filter((notice) => notice.kind === kind).length <= counts[kind],
      ),
  ),
);
export function labReviewNeedsPartialAcknowledgement(
  summary: typeof LabExtractionReviewSummary.Type,
) {
  return (
    summary.counts.ambiguous_result +
      summary.counts.unsupported_label +
      summary.counts.long_line +
      summary.counts.candidate_limit +
      summary.counts.blank_page >
    0
  );
}

export const OcrLabSource = Schema.Struct({
  recognition: Schema.optional(Schema.Literal("device")),
  extracted: Schema.Struct(reviewedFields),
  proposalId: UuidString,
  rawLabel: labText,
  line: Schema.optionalKey(lineNumber),
  reviewCoverage: Schema.optionalKey(
    Schema.Struct({
      currentCandidates: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 80 })),
      counts: reviewCounts,
      partialReviewAcknowledged: Schema.Boolean,
    }),
  ),
  evidence: ocrEvidence,
  collectionEvidence: Schema.NullOr(ocrEvidence),
  referenceRange: Schema.NullOr(labText),
  reviewedRevision: Schema.NonEmptyString,
  reviewedAt: isoDateTimeSchema,
});

const proposedFields = {
  id: UuidString,
  ...reviewedFields,
};
export const LabExtractionRow = Schema.Struct({
  ...proposedFields,
  analyte: OcrLabAnalyte,
  rawLabel: labText,
  line: lineNumber,
  priorResultText: Schema.NullOr(labText),
  referenceRange: Schema.NullOr(labText),
  evidence: ocrEvidence,
  collectionEvidence: Schema.NullOr(ocrEvidence),
});
export const LabExtractionProposal = Schema.Struct({
  recognition: Schema.optional(Schema.Literal("device")),
  proposalId: UuidString,
  patientId: UuidString,
  consultationId: Schema.NullOr(UuidString),
  revision: Schema.NonEmptyString,
  approvalRequired: Schema.Literal(true),
  rows: Schema.Array(LabExtractionRow).check(Schema.isMaxLength(80)),
  reviewSummary: LabExtractionReviewSummary,
  report: OcrExtractionResult,
}).check(
  Schema.makeFilter(({ rows, reviewSummary }) => rows.length === reviewSummary.currentCandidates),
);

export const ApproveLabExtractionInput = Schema.Struct({
  approved: Schema.Literal(true),
  expectedRevision: Schema.NonEmptyString,
  partialReviewAcknowledged: Schema.optionalKey(Schema.Literal(true)),
  rows: Schema.NonEmptyArray(
    Schema.Struct({ ...proposedFields, collectionDate: calendarDateSchema }),
  ).check(Schema.isMaxLength(80)),
});

export const OcrUploadInput = Schema.Struct({
  mediaType: OcrMediaType,
  contentBase64: Schema.NonEmptyString.check(Schema.isMaxLength(Math.ceil(ocrMaxBytes / 3) * 4)),
});

export const LabExtractionInput = OcrUploadInput.pipe(
  Schema.fieldsAssign({
    consultationId: Schema.optional(UuidString),
    refineLabels: Schema.optional(Schema.Boolean),
    deviceOcrReport: Schema.optional(OcrExtractionResult),
    expectedAiChoiceAt: Schema.optional(Schema.NullOr(isoDateTimeSchema)),
  }),
);
