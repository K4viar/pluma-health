import { Schema } from "effect";

export const sncrRegimeSchema = Schema.Literals(["RCE", "RET", "NRA", "NRB", "NRB2", "NRR", "NRT"]);
export const rxRegimeSchema = Schema.Literals(["ordinary", ...sncrRegimeSchema.literals]);
export type RxRegime = typeof rxRegimeSchema.Type;
export type SncrRegime = typeof sncrRegimeSchema.Type;

const row = {
  lineIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  medicationName: Schema.NonEmptyString,
};
export const verifiedRegimeItemSchema = Schema.Struct({
  ...row,
  status: Schema.Literal("verified"),
  regime: rxRegimeSchema,
  presentationIdentity: Schema.NonEmptyString,
  sourceVersion: Schema.NonEmptyString,
  sourceRef: Schema.NonEmptyString,
});
export const unresolvedRegimeItemSchema = Schema.Struct({
  ...row,
  status: Schema.Literal("unresolved"),
  reason: Schema.Literals(["unknown", "ambiguous", "incompatible", "staleEvidence"]),
});
export const regimeItemSchema = Schema.Union([
  verifiedRegimeItemSchema,
  unresolvedRegimeItemSchema,
]);
export type RegimeItem = typeof regimeItemSchema.Type;

const regimeItems = Schema.Array(regimeItemSchema).check(Schema.isMinLength(1));
const verifiedItems = Schema.Array(verifiedRegimeItemSchema).check(Schema.isMinLength(1));
export const regimeAssessmentSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("single"),
    regime: rxRegimeSchema,
    policyVersion: Schema.NonEmptyString,
    items: verifiedItems,
  }).check(
    Schema.makeFilter(
      ({ items, regime }) =>
        items.every((item) => item.regime === regime) &&
        (regime === "ordinary" || regime === "RCE" || regime === "RET" || items.length === 1),
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("needs_review"),
    policyVersion: Schema.NonEmptyString,
    items: regimeItems,
  }).check(Schema.makeFilter(({ items }) => items.some((item) => item.status === "unresolved"))),
  Schema.Struct({
    kind: Schema.Literal("split_required"),
    policyVersion: Schema.NonEmptyString,
    items: verifiedItems,
  }).check(
    Schema.makeFilter(
      ({ items }) =>
        new Set(items.map((item) => item.regime)).size > 1 ||
        (items.length > 1 &&
          items.some(
            (item) => item.regime !== "ordinary" && item.regime !== "RCE" && item.regime !== "RET",
          )),
    ),
  ),
]).check(Schema.makeFilter(({ items }) => items.every((item, index) => item.lineIndex === index)));
export type RegimeAssessment = typeof regimeAssessmentSchema.Type;

export const prescriptionDeliveryOperationSchema = Schema.Literals([
  "internal_record",
  "paper",
  "electronic",
  "external_provider",
]);
export type PrescriptionDeliveryOperation = typeof prescriptionDeliveryOperationSchema.Type;

const decision = {
  operation: prescriptionDeliveryOperationSchema,
  policyVersion: Schema.NonEmptyString,
  guidance: Schema.NonEmptyString,
  sncrNumberRequirement: Schema.Literals(["unknown", "not_required", "transition", "required"]),
};
export const prescriptionDeliveryDecisionSchema = Schema.Union([
  Schema.Struct({ ...decision, status: Schema.Literal("allowed") }),
  Schema.Struct({
    ...decision,
    status: Schema.Literal("blocked"),
    code: Schema.Literals([
      "classification_required",
      "split_required",
      "sncr_not_supported",
      "paper_model_not_supported",
      "invalid_issue_date",
    ]),
  }),
]);
export type PrescriptionDeliveryDecision = typeof prescriptionDeliveryDecisionSchema.Type;
