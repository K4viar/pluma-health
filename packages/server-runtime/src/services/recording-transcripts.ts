import { prepareClinicalRecord, prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import { BlobId, TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import type {
  TranscriptFinal,
  TranscriptInterim,
  TranscriptRefined,
} from "@pluma/contracts/realtime/audio-stream";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import type { ClinicalContext } from "../native-clinical/context";
import { refreshAudioReviewTelemetry } from "./audio-review-telemetry";
import { stableId } from "./encounter-identity";

function store(context: ClinicalContext, { kind: _, ...turn }: TranscriptFinal) {
  if (context.find("transcriptFinal", turn.turnId)) return false;
  context.vault.append(
    prepareTranscriptFinal(context.actor, { ...turn, factType: "transcript_final" }, turn.turnId),
    nativeVaultReducer,
  );
  return true;
}

export class RecordingTranscripts {
  readonly turns = new Map<TranscriptTurnId, TranscriptFinal>();
  private readonly revisions = new Map<string, number | TranscriptTurnId>();

  interim(event: TranscriptInterim) {
    const segment = event.segment;
    if (!segment) return true;
    const previous = this.revisions.get(segment.id);
    if (typeof previous === "string" || segment.revision <= (previous ?? -1)) return false;
    this.revisions.set(segment.id, segment.revision);
    return true;
  }

  accept(context: ClinicalContext, event: TranscriptFinal | TranscriptRefined, refine: boolean) {
    if (event.kind === "refined") {
      const turnId = this.revisions.get(event.segmentId);
      if (!refine || typeof turnId !== "string") return null;
      const greedy = this.turns.get(turnId);
      if (
        !greedy?.segment ||
        greedy.uncertainties !== undefined ||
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
      const previous = context.require("transcriptFinal", turnId);
      const entity = { ...previous.entity, text: event.text, segment, uncertainties };
      context.vault.append(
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
      const { factType: _, ...fields } = entity;
      const turn = { ...greedy, ...fields };
      this.turns.set(turn.turnId, turn);
      return { ...event, ...turn, kind: "refined" as const, uncertainties };
    }
    const { segment, streamId } = event;
    if (!event.text.trim() || (segment && typeof this.revisions.get(segment.id) === "string"))
      return null;
    const turnId = TranscriptTurnId.make(stableId("transcript", streamId, String(event.sequence)));
    const turn = { ...event, turnId, audioBlobId: BlobId.make(streamId) };
    if (!store(context, turn)) return null;
    if (segment) this.revisions.set(segment.id, turnId);
    this.turns.set(turnId, turn);
    return turn;
  }

  finish(context: ClinicalContext, patientId: string, encounterId: string) {
    if ([...this.turns.values()].some((turn) => turn.uncertainties?.length)) {
      refreshAudioReviewTelemetry(context.vault, patientId, encounterId);
    }
  }
}
