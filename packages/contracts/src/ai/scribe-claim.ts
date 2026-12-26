import { Schema } from "effect";
import { EvidenceRef } from "../primitives/provenance";
import { NonEmptyString } from "../schema";

// The snapshot binds an excerpt to its source content, not to a guessed vault revision.
export const ScribeClaimEvidence = Schema.Struct({
  ...EvidenceRef.fields,
  sourceId: NonEmptyString,
  excerpt: NonEmptyString,
  sourceSnapshot: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
export type ScribeClaimEvidence = typeof ScribeClaimEvidence.Type;

const claimIdentity = {
  id: NonEmptyString,
  section: NonEmptyString,
  text: NonEmptyString,
};

export const ScribeClaim = Schema.Union([
  Schema.Struct({
    ...claimIdentity,
    status: Schema.Literal("supported"),
    basis: Schema.Literals(["literal", "bounded_paraphrase"]),
    evidence: Schema.NonEmptyArray(ScribeClaimEvidence),
  }),
  Schema.Struct({
    ...claimIdentity,
    status: Schema.Literal("documented"),
    basis: Schema.Literal("existing_record"),
    evidence: Schema.NonEmptyArray(ScribeClaimEvidence),
  }),
  Schema.Struct({
    ...claimIdentity,
    status: Schema.Literal("held"),
    reason: Schema.Literals([
      "no_citation",
      "insufficient_support",
      "acoustic_uncertainty",
      "manual_precedence",
      "unverified_field",
      "transcript_fallback",
      "input_limit",
    ]),
    evidence: Schema.Array(ScribeClaimEvidence),
  }),
]);
export type ScribeClaim = typeof ScribeClaim.Type;
export const ScribeGrounding = Schema.Struct({
  version: Schema.Literal("scribe-claims-v1"),
  claims: Schema.Array(ScribeClaim).check(Schema.isMaxLength(128)),
  omitted: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type ScribeGrounding = typeof ScribeGrounding.Type;
