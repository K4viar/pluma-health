import { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import { Schema } from "effect";
import { TranscriptFinalSchema, type TranscriptFinal } from "./longitudinal";
import { ClinicalFactError } from "./patient";

const equivalentTurn = Schema.toEquivalence(TranscriptFinalSchema);
const equivalentSpan = Schema.toEquivalence(AcousticUncertainty);

export type TranscriptReviewChange =
  | { readonly id: string; readonly promoted: true }
  | {
      readonly id: string;
      readonly promoted?: true;
      readonly status: Exclude<AcousticUncertainty["status"], "open" | undefined>;
      readonly chosenText: string;
      readonly noteScope?: "clause";
      readonly resolvedAt: string;
      readonly reviewTimeMs?: number;
    };

export function reviewedTranscript(
  turn: typeof TranscriptFinalSchema.Type,
  changes: readonly TranscriptReviewChange[],
) {
  const edits = new Map(changes.map((change) => [change.id, change]));
  if (edits.size !== changes.length || !turn.uncertainties)
    throw new ClinicalFactError("invalid-fact");
  const uncertainties = turn.uncertainties.map((span) => {
    const change = edits.get(span.id);
    if (!change) return span;
    edits.delete(span.id);
    return { ...span, ...change };
  });
  if (edits.size) throw new ClinicalFactError("not-found");
  return { ...turn, uncertainties };
}

function acousticEvidence({
  status: _status,
  chosenText: _choice,
  noteScope: _noteScope,
  resolvedAt: _time,
  reviewTimeMs: _duration,
  promoted: _promoted,
  ...acoustics
}: AcousticUncertainty) {
  return acoustics;
}

export function validateNewTranscript(turn: TranscriptFinal) {
  if (
    turn.uncertainties?.some(
      (span) =>
        (span.status !== undefined && span.status !== "open") ||
        span.promoted ||
        span.chosenText !== undefined ||
        span.resolvedAt !== undefined ||
        span.reviewTimeMs !== undefined,
    )
  )
    throw new ClinicalFactError("invalid-fact");
}

export function validateTranscriptReview(
  original: typeof TranscriptFinalSchema.Type,
  next: typeof TranscriptFinalSchema.Type,
) {
  const before = original.uncertainties;
  const after = next.uncertainties;
  if (
    !before ||
    !after ||
    before.length !== after.length ||
    !equivalentTurn({ ...original, uncertainties: after }, next)
  )
    throw new ClinicalFactError("conflict");
  let changed = false;
  for (const [index, span] of after.entries()) {
    const prior = before[index]!;
    if (equivalentSpan(prior, span)) continue;
    if (
      (prior.status !== undefined && prior.status !== "open") ||
      (prior.promoted && !span.promoted) ||
      !equivalentSpan(acousticEvidence(prior), acousticEvidence(span))
    )
      throw new ClinicalFactError("conflict");
    if (span.status === undefined || span.status === "open") {
      if (
        prior.promoted ||
        !span.promoted ||
        span.chosenText !== undefined ||
        span.resolvedAt !== undefined ||
        span.reviewTimeMs !== undefined
      )
        throw new ClinicalFactError("invalid-fact");
    } else if (
      span.chosenText === undefined ||
      span.resolvedAt === undefined ||
      ((span.status === "confirmed_original" || span.status === "dismissed") &&
        span.chosenText !== span.surfaceText) ||
      (span.status === "replaced_with_alternative" &&
        !span.alternatives.some((alternative) => alternative.text === span.chosenText)) ||
      (span.status === "resolved_by_note" && span.reviewTimeMs !== undefined)
    )
      throw new ClinicalFactError("invalid-fact");
    changed = true;
  }
  if (!changed) throw new ClinicalFactError("no-op");
}
