import { Schema } from "effect";
import type { ScribeClaim, ScribeDraftProposal } from "./scribe";
import { UuidString } from "../schema";
import { documentHeadSchema } from "../clinical/document-identity";
import { isoDateTimeSchema } from "../shared";
import { EvidenceSourceKind } from "../primitives/provenance";

const key = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300));
const text = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(8000));
const digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
export const ScribeDecisionInput = Schema.Struct({
  requestId: UuidString,
  proposalId: UuidString,
  decisions: Schema.NonEmptyArray(
    Schema.Union([
      Schema.Struct({ claimId: key, action: Schema.Literals(["accept", "reject"]) }),
      Schema.Struct({ claimId: key, action: Schema.Literal("edit"), text }),
    ]),
  ).check(Schema.isMaxLength(128)),
});
export type ScribeDecisionInput = typeof ScribeDecisionInput.Type;

const source = Schema.Struct({
  sourceKind: EvidenceSourceKind,
  sourceId: key,
  sourceSnapshot: digest,
});
const item = Schema.Struct({
  claimId: key,
  section: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  action: Schema.Literals(["accept", "edit", "reject"]),
  support: Schema.Literals(["supported", "documented", "held"]),
  proposedDigest: digest,
  // Only accepted clinician wording can later be matched to a real note revision.
  insertion: Schema.NullOr(
    Schema.Struct({
      digest,
      lines: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 128 })),
    }),
  ),
  evidence: Schema.Array(source).check(Schema.isMaxLength(128)),
});
export const ScribeDecisionReceipt = Schema.Struct({
  id: UuidString,
  proposalId: UuidString,
  consultationId: UuidString,
  patientId: UuidString,
  actorId: key,
  createdAt: isoDateTimeSchema,
  generation: Schema.Literals(["sources", "model"]),
  configuredModel: Schema.NullOr(key),
  policy: Schema.Literal("scribe-claims-v1"),
  evidenceDigest: key,
  noteSourceHead: documentHeadSchema,
  items: Schema.NonEmptyArray(item).check(Schema.isMaxLength(128)),
  status: Schema.Literals(["reviewed_only", "draft_only", "recorded"]),
  recordedRevision: Schema.optionalKey(
    Schema.Struct({
      revisionId: UuidString,
      sourceHead: documentHeadSchema,
      recordedAt: isoDateTimeSchema,
    }),
  ),
});
export type ScribeDecisionReceipt = typeof ScribeDecisionReceipt.Type;
export const ScribeDecisionResult = Schema.Struct({
  receipt: ScribeDecisionReceipt,
  replayed: Schema.Boolean,
  insertions: Schema.Array(Schema.Struct({ claimId: key, section: item.fields.section, text })),
});
export const ScribeGeneration = Schema.Struct({
  id: UuidString,
  patientId: UuidString,
  consultationId: UuidString,
  actorId: key,
  createdAt: isoDateTimeSchema,
  generation: Schema.Literals(["sources", "model"]),
  configuredModel: Schema.NullOr(key),
  noteSourceHead: documentHeadSchema,
  evidenceDigest: key,
  claimCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 128 })),
});
export type ScribeGeneration = typeof ScribeGeneration.Type;
export const ScribeDecisionList = Schema.Struct({
  generations: Schema.Array(ScribeGeneration),
  receipts: Schema.Array(ScribeDecisionReceipt),
});

// A preview or an acoustic target never authorizes insertion. Structured conflicts
// and field review metadata are independently enforced even for supported claims.
export function scribeInsertionAllowed(draft: ScribeDraftProposal, claim: ScribeClaim) {
  return (
    claim.status === "supported" &&
    !draft.conflicts.some((conflict) => conflict.field === claim.section) &&
    (!draft.fieldReviews || draft.fieldReviews[claim.section]?.status === "filled") &&
    !(draft.pendingReview ?? []).some(
      (target) => target.targetDomain === "anamnesis" && target.targetPath === claim.section,
    )
  );
}
