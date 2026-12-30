import type { EvidenceRef } from "@pluma/contracts/primitives/provenance";
import {
  acousticReviewInstructions,
  applyAcousticNoteReview,
  reviewedTurnText,
  validateAcousticReview,
  serializeAcousticTurn,
  type AcousticTurn,
} from "./acoustic-review";

export interface ScoreSource extends AcousticTurn {
  /** Non-current, ambiguous or nonnumeric lab sources remain available as narrative only. */
  readonly exactScoreEvidence?: boolean;
  readonly sourceKind: EvidenceRef["sourceKind"];
  readonly sourceId: string;
  readonly timestampMs?: number;
  readonly observedAt?: string;
  readonly speaker?: EvidenceRef["speaker"];
}

export function acousticSources(sources: readonly ScoreSource[]) {
  return {
    turns: sources.filter(
      (source) => source.sourceKind === "audio_transcript" && source.uncertainties?.length,
    ),
    manualNotes: sources
      .filter(({ sourceKind }) => sourceKind === "manual_note" || sourceKind === "clinician_input")
      .map(({ text }) => text),
  };
}

export function sourcesWithDoctorNotes(sources: readonly ScoreSource[]) {
  const acoustic = acousticSources(sources);
  if (!acoustic.turns.length) return sources;
  const review = validateAcousticReview({ ...acoustic, targets: [] });
  return sources.map((source) => applyAcousticNoteReview(source, review));
}

export const routingSourceText = (source: ScoreSource) =>
  source.sourceKind === "audio_transcript" ? reviewedTurnText(source) : source.text;

export function sourceHeader(source: ScoreSource, index: number) {
  const metadata = [
    source.sourceKind,
    source.observedAt && "data=" + source.observedAt,
    source.speaker && "falante=" + source.speaker,
    source.timestampMs !== undefined && "offset_ms=" + source.timestampMs,
  ]
    .filter(Boolean)
    .join(", ");
  return `Fonte ${index} (${metadata})`;
}
export function scoreEvidenceRef(source: ScoreSource, excerpt: string) {
  return {
    sourceKind: source.sourceKind,
    sourceId: source.sourceId,
    excerpt,
    ...(source.observedAt && { observedAt: source.observedAt }),
    ...(source.speaker && { speaker: source.speaker }),
    ...(source.timestampMs !== undefined && { timestampMs: source.timestampMs }),
  };
}
export function formatModelSources(sources: readonly ScoreSource[]) {
  const notes = sources
    .map(
      (source, index) =>
        `${sourceHeader(source, index)}: ${source.sourceKind === "audio_transcript" ? serializeAcousticTurn(source) : source.text}`,
    )
    .join("\n");
  return sources.some((source) =>
    source.uncertainties?.some((span) => !span.status || span.status === "open"),
  )
    ? `${acousticReviewInstructions}\n${notes}`
    : notes;
}
