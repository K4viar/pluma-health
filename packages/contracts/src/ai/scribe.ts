import { ScribeGrounding } from "./scribe-claim";
export { ScribeClaim, ScribeClaimEvidence, ScribeGrounding } from "./scribe-claim";
import { Schema } from "effect";
import { SemanticFieldReview } from "./semantic-fields";
import { acousticProposalReviewFields } from "../realtime/acoustic-review";
import { EncounterId, PatientId, ProposalId } from "../primitives/ids";
import { EvidenceRef } from "../primitives/provenance";
import { NonEmptyString } from "../schema";
import { isoDateTimeSchema, jsonValueSchema } from "../shared";

export const SourceConflict = Schema.Struct({
  field: NonEmptyString,
  manualValue: jsonValueSchema,
  competingSource: Schema.Literals(["structured_chart", "audio_transcript"]),
  competingValue: jsonValueSchema,
  resolution: Schema.Literal("kept_manual"),
  evidence: EvidenceRef,
});
export type SourceConflict = Schema.Schema.Type<typeof SourceConflict>;

export const ScribeDraftProposal = Schema.Struct({
  ...acousticProposalReviewFields,
  proposalId: ProposalId,
  aiChoiceAt: Schema.optional(Schema.NullOr(isoDateTimeSchema)),
  encounterId: EncounterId,
  patientId: PatientId,
  generation: Schema.Literals(["sources", "model"]),
  grounding: Schema.optionalKey(ScribeGrounding),
  // Presentation preview for old records and acoustic review; never an insertion authority.
  sections: Schema.Record(Schema.String, Schema.String),
  fieldReviews: Schema.optional(Schema.Record(Schema.String, SemanticFieldReview)),
  conflicts: Schema.Array(SourceConflict),
  evidence: Schema.Array(EvidenceRef),
  createdAt: isoDateTimeSchema,
});
export type ScribeDraftProposal = Schema.Schema.Type<typeof ScribeDraftProposal>;
