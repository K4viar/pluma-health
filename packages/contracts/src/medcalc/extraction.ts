import { Schema } from "effect";
import { acousticProposalReviewFields, pendingAudioReview } from "../realtime/acoustic-review";
import { CalculatorId, EncounterId, PatientId, ProposalId } from "../primitives/ids";
import { EngineStamp, EvidenceRef } from "../primitives/provenance";
import { NonEmptyString } from "../schema";
import { jsonValueSchema } from "../shared";
import { ScoreTrace } from "./score-trace";

const observedEvidence = Schema.Struct({ ...EvidenceRef.fields, sourceId: NonEmptyString });
const checkedEvidence = Schema.Struct({
  ...EvidenceRef.fields,
  checkedSources: Schema.NonEmptyArray(NonEmptyString),
});

export const TriStateField = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("Confirmed"),
    pendingReview: pendingAudioReview,
    value: jsonValueSchema,
    evidence: observedEvidence,
  }),
  Schema.Struct({
    state: Schema.Literal("ExplicitlyDenied"),
    evidence: observedEvidence,
    pendingReview: pendingAudioReview,
  }),
  Schema.Struct({
    state: Schema.Literal("Missing"),
    pendingReview: pendingAudioReview,
    evidence: checkedEvidence,
    reason: Schema.optional(NonEmptyString),
  }),
]);
export type TriStateField = Schema.Schema.Type<typeof TriStateField>;

const cardFields = {
  ...acousticProposalReviewFields,
  proposalId: ProposalId,
  encounterId: EncounterId,
  patientId: PatientId,
  calculatorId: CalculatorId,
  calculatorName: NonEmptyString,
  calculatorVersion: NonEmptyString,
  fields: Schema.Record(Schema.String, TriStateField),
};

export const ComputableScoreCard = Schema.Struct({
  ...cardFields,
  kind: Schema.Literal("computable"),
  scoreDisplay: NonEmptyString,
  numericScore: Schema.optional(Schema.Finite),
  category: NonEmptyString,
  severity: NonEmptyString,
  interpretation: NonEmptyString,
  engineStamp: EngineStamp,
  engineResult: Schema.optional(jsonValueSchema),
  trace: Schema.optional(ScoreTrace),
});
export type ComputableScoreCard = Schema.Schema.Type<typeof ComputableScoreCard>;

export const PartialScoreCard = Schema.Struct({
  ...cardFields,
  kind: Schema.Literal("partial"),
  missingFields: Schema.NonEmptyArray(NonEmptyString),
  interimUnavailable: Schema.optional(Schema.Literal(true)),
  interimInterpretation: Schema.optional(
    Schema.Struct({
      summary: NonEmptyString,
      severity: NonEmptyString,
      warnings: Schema.optional(
        Schema.Array(Schema.Struct({ level: NonEmptyString, message: NonEmptyString })),
      ),
    }),
  ),
});
export type PartialScoreCard = Schema.Schema.Type<typeof PartialScoreCard>;

export const ScoreProposalCard = Schema.Union([ComputableScoreCard, PartialScoreCard]);
export type ScoreProposalCard = Schema.Schema.Type<typeof ScoreProposalCard>;
