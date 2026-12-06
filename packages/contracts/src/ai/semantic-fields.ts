import { Schema } from "effect";

export const SemanticFieldStatus = Schema.Literals([
  "filled",
  "missing",
  "uncertain",
  "conflicting",
]);
export type SemanticFieldStatus = typeof SemanticFieldStatus.Type;

export const SemanticFieldReview = Schema.Struct({
  status: SemanticFieldStatus,
  reason: Schema.String,
});
