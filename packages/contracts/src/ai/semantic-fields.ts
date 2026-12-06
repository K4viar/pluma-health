import { Schema } from "effect";

export const SemanticFieldStatus = Schema.Literals([
  "filled",
  "missing",
  "uncertain",
  "conflicting",
]);
export type SemanticFieldStatus = typeof SemanticFieldStatus.Type;

export const SemanticFieldKind = Schema.Literals([
  "narrative",
  "observation",
  "measurement",
  "result",
  "status",
]);
export type SemanticFieldKind = typeof SemanticFieldKind.Type;

export const SemanticFieldValue = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("measurement"),
    measurements: Schema.NonEmptyArray(
      Schema.Struct({
        label: Schema.optional(Schema.String),
        value: Schema.Finite,
        unit: Schema.optional(Schema.String),
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literals(["narrative", "observation", "result", "status"]),
    value: Schema.Trim.check(Schema.isMinLength(1)),
  }),
]);
export type SemanticFieldValue = typeof SemanticFieldValue.Type;

export const SemanticFieldReview = Schema.Struct({
  status: SemanticFieldStatus,
  reason: Schema.String,
  value: Schema.optional(SemanticFieldValue),
});
