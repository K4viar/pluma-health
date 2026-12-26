import { prepareClinicalRecord, prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import { BlobId, TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import { Schema } from "effect";
import { AppError } from "@pluma/shared/errors";
import {
  TranscriptFinal,
  type TranscriptInterim,
  type TranscriptRefined,
} from "@pluma/contracts/realtime/audio-stream";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import type { ClinicalContext } from "../native-clinical/context";
import { refreshAudioReviewTelemetry } from "./audio-review-telemetry";
import { stableId } from "./encounter-identity";

const decodeFinal = Schema.decodeUnknownSync(TranscriptFinal);
// Bounded per recording: only IDs/heads live here, not a second plaintext transcript.
const maxConsolidatedTurns = 32_768;

export class RecordingTranscripts {
  private readonly heads = new Map<TranscriptTurnId, string>();
  private hasUncertainties = false;
  private readonly interims = new Map<string, number>();
  private readonly finalSegments = new Map<string, TranscriptTurnId>();
  constructor(
    private readonly scope: Pick<TranscriptFinal, "streamId" | "encounterId" | "patientId">,
  ) {}
  private matches(event: TranscriptInterim | TranscriptFinal | TranscriptRefined) {
    return (
      event.streamId === this.scope.streamId &&
      event.encounterId === this.scope.encounterId &&
      event.patientId === this.scope.patientId
    );
  }

  get hasFinals() {
    return this.heads.size > 0;
  }
  ownedRecord(context: ClinicalContext, id: TranscriptTurnId) {
    const record = context.find("transcriptFinal", id);
    // A conflicted projection can still expose the common ancestor with our original head.
    return record &&
      !record.deleted &&
      this.heads.get(id) === record.revision.head &&
      !context.vault.readStreamConflict(record.streamId)
      ? record
      : null;
  }

  // Materialize text only for the bounded local diarization job, after reauthorization.
  forDiarization(context: ClinicalContext) {
    return Array.from(this.heads.keys()).flatMap((id) => {
      const record = this.ownedRecord(context, id);
      if (!record) return [];
      return [decodeFinal({ ...record.entity, kind: "final" })];
    });
  }

  interim(event: TranscriptInterim) {
    if (!this.matches(event)) return false;
    const segment = event.segment;
    if (!segment) return true;
    if (
      this.finalSegments.has(segment.id) ||
      segment.revision <= (this.interims.get(segment.id) ?? -1)
    )
      return false;
    this.interims.delete(segment.id);
    if (this.interims.size >= 128) {
      const oldest = this.interims.keys().next();
      if (!oldest.done) this.interims.delete(oldest.value);
    }
    this.interims.set(segment.id, segment.revision);
    return true;
  }

  accept(context: ClinicalContext, event: TranscriptFinal | TranscriptRefined, refine: boolean) {
    if (!this.matches(event)) return null;
    if (event.kind === "refined") {
      const turnId = this.finalSegments.get(event.segmentId);
      if (!refine || typeof turnId !== "string") return null;
      const previous = this.ownedRecord(context, turnId);
      if (!previous) return null;
      const greedy = previous.entity;
      if (
        !greedy?.segment ||
        greedy.uncertainties !== undefined ||
        greedy.sequence !== event.sequence ||
        event.speakerId !== greedy.segment.speakerId ||
        event.revision <= greedy.segment.revision ||
        greedy.startedAtMs !== event.startedAtMs ||
        greedy.endedAtMs !== event.endedAtMs
      )
        return null;
      const uncertainties = event.uncertainties.map((item) => ({
        ...item,
        id: `u_${stableId("uncertainty", greedy.turnId, item.id)}`,
      }));
      const segment = { ...greedy.segment, revision: event.revision };
      const entity = { ...previous.entity, text: event.text, segment, uncertainties };
      const saved = context.vault.append(
        prepareClinicalRecord(context.actor, {
          kind: "transcriptFinal",
          entityId: turnId,
          entity,
          previous,
          type: "TranscriptRefined.v1",
          intent: null,
          requestId: stableId("transcript-refinement", turnId, String(event.revision)),
          reason: "Refinamento acústico do turno de transcrição",
        }),
        nativeVaultReducer,
      );
      this.heads.set(turnId, saved.head);
      this.hasUncertainties ||= uncertainties.length > 0;
      return {
        ...event,
        turnId,
        ...(entity.audioBlobId && { audioBlobId: BlobId.make(entity.audioBlobId) }),
        recordedAt: entity.recordedAt,
        segment,
        uncertainties,
      };
    }
    const { segment, streamId } = event;
    if (!event.text.trim() || (segment && this.finalSegments.has(segment.id))) return null;
    const turnId = TranscriptTurnId.make(stableId("transcript", streamId, String(event.sequence)));
    const turn = { ...event, turnId, audioBlobId: BlobId.make(streamId) };
    if (context.find("transcriptFinal", turnId)) return null;
    if (this.heads.size >= maxConsolidatedTurns)
      throw new AppError(
        "Limite de turnos da gravação atingido. A transcrição ficou incompleta.",
        409,
      );
    const { kind: _, ...fields } = turn;
    const saved = context.vault.append(
      prepareTranscriptFinal(context.actor, { ...fields, factType: "transcript_final" }, turnId),
      nativeVaultReducer,
    );
    this.heads.set(turnId, saved.head);
    this.hasUncertainties ||= Boolean(turn.uncertainties?.length);
    if (segment) {
      this.interims.delete(segment.id);
      this.finalSegments.set(segment.id, turnId);
    }
    return turn;
  }

  finish(context: ClinicalContext) {
    if (this.hasUncertainties) {
      refreshAudioReviewTelemetry(context.vault, this.scope.patientId, this.scope.encounterId);
    }
  }
}
