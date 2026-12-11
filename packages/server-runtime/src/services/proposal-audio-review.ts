import { validateAcousticReview } from "@pluma/ai-pipeline";
import { reviewedTranscript, type TranscriptReviewChange } from "@pluma/clinical-facts/record";
import type {
  AcousticUncertainty,
  PendingReviewItem,
} from "@pluma/contracts/realtime/audio-stream";
import { AppError } from "@pluma/shared/errors";
import type { NativeClinicalRepository } from "./native-clinical";
import { refreshAudioReviewTelemetry } from "./audio-review-telemetry";

export interface ProposalAudioReview {
  readonly pendingReview?: readonly PendingReviewItem[];
  readonly resolvedByDoctorNoteIds?: readonly string[];
}

export function persistProposalReview(
  repo: NativeClinicalRepository,
  source: {
    readonly patientId: string;
    readonly encounterId: string;
    readonly manualSections: Readonly<Record<string, string>>;
    readonly transcriptTurns: readonly {
      readonly turnId: string;
      readonly text: string;
      readonly uncertainties?: readonly AcousticUncertainty[];
    }[];
  },
  proposals: readonly ProposalAudioReview[],
) {
  const promoted = new Set(
    proposals.flatMap((proposal) =>
      (proposal.pendingReview ?? []).map((item) => item.uncertaintyId),
    ),
  );
  const { noteChoices, noteClauseIds } = validateAcousticReview({
    turns: source.transcriptTurns,
    manualNotes: Object.values(source.manualSections),
    targets: [],
  });
  let changed = false;
  for (const turn of source.transcriptTurns) {
    if (!turn.uncertainties?.length) continue;
    const edits: TranscriptReviewChange[] = [];
    for (const span of turn.uncertainties) {
      if (span.status && span.status !== "open") continue;
      const choice = noteChoices[span.id];
      if (typeof choice === "string") {
        edits.push({
          id: span.id,
          status: "resolved_by_note",
          chosenText: choice,
          ...(noteClauseIds.includes(span.id) && { noteScope: "clause" as const }),
          resolvedAt: repo.context.now(),
        });
      } else if (promoted.has(span.id) && !span.promoted) {
        edits.push({ id: span.id, promoted: true });
      }
    }
    if (!edits.length) continue;
    const record = repo.context.require("transcriptFinal", turn.turnId);
    if (
      record.entity.patientId !== source.patientId ||
      record.entity.encounterId !== source.encounterId
    ) {
      throw new AppError("O vínculo da transcrição mudou.", 409);
    }
    repo.context.save(
      "transcriptFinal",
      turn.turnId,
      reviewedTranscript(record.entity, edits),
      edits,
      {
        type: "TranscriptReviewed.v1",
        reason: "Revisão acústica das fontes da proposta",
      },
    );
    changed = true;
  }
  if (changed)
    refreshAudioReviewTelemetry(repo.context.vault, source.patientId, source.encounterId);
  return changed;
}
