import { Schema } from "effect";
import { EvidenceRef } from "../primitives/provenance";
import { UuidString } from "../schema";
import { calendarDateSchema, isoDateTimeSchema } from "../shared";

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
});

export const OcrLabAnalyte = Schema.Literals([
  "creatinine",
  "egfr",
  "urea",
  "hemoglobin",
  "platelets",
  "leukocytes",
  "sodium",
  "potassium",
  "hba1c",
  "glucose",
  "tsh",
  "ast",
  "alt",
  "bilirubin_total",
  "bilirubin_direct",
  "bilirubin_indirect",
  "crp",
  "inr",
]);

export const ocrLabAnalyteLabels: Record<typeof OcrLabAnalyte.Type, string> = {
  egfr: "TFGe",
  creatinine: "Creatinina sérica",
  urea: "Ureia",
  hemoglobin: "Hemoglobina",
  platelets: "Plaquetas",
  leukocytes: "Leucócitos",
  sodium: "Sódio",
  potassium: "Potássio",
  hba1c: "HbA1c",
  glucose: "Glicemia",
  tsh: "TSH",
  ast: "Aspartato aminotransferase (AST/TGO)",
  alt: "Alanina aminotransferase (ALT/TGP)",
  bilirubin_total: "Bilirrubina total",
  bilirubin_direct: "Bilirrubina direta",
  bilirubin_indirect: "Bilirrubina indireta",
  crp: "Proteína C reativa",
  inr: "INR",
};

const labText = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120));
export const LabValue = Schema.Union([
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  Schema.Struct({ kind: Schema.Literal("qualitative"), text: labText }),
]);

const ocrEvidence = EvidenceRef.pipe(
  Schema.fieldsAssign({ sourceKind: Schema.Literal("lab_result"), page, excerpt }),
);

const reviewedFields = {
  value: LabValue,
  unit: Schema.NullOr(labText),
  collectionDate: Schema.NullOr(calendarDateSchema),
};

export const OcrLabSource = Schema.Struct({
  recognition: Schema.optional(Schema.Literal("device")),
  extracted: Schema.Struct(reviewedFields),
  proposalId: UuidString,
  rawLabel: labText,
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
  report: OcrExtractionResult,
});

export const ApproveLabExtractionInput = Schema.Struct({
  approved: Schema.Literal(true),
  expectedRevision: Schema.NonEmptyString,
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
