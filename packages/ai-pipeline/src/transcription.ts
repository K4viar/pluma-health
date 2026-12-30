import type { SttProvider } from "@pluma/contracts/ai/provider-config";
import type { AudioStreamId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import {
  LiveTranscriptEvent,
  type RefinedSegment,
  type TranscriptFinal,
  type TranscriptInterim,
  TranscriptSpeaker,
} from "@pluma/contracts/realtime/audio-stream";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { AiPipelineError } from "./model-output";

export interface TranscriptionInput {
  readonly streamId: AudioStreamId;
  readonly encounterId: EncounterId;
  readonly patientId: PatientId;
  readonly frames: Stream.Stream<Uint8Array, AiPipelineError>;
  /** Called at the receiver boundary, after buffering or model admission. */
  readonly beforeSend?: (signal: AbortSignal) => Promise<void>;
  /** Called before flushing already-admitted audio when finalizing a stream. */
  readonly beforeFinish?: (signal: AbortSignal) => Promise<void>;
  readonly firstSequence?: number;
  readonly localProvider?: SttProvider;
}

export type RecognizedTurn =
  | RefinedSegment
  | Pick<TranscriptInterim, "kind" | "text" | "speaker" | "segment" | "startedAtMs" | "updatedAtMs">
  | Pick<
      TranscriptFinal,
      "kind" | "text" | "speaker" | "segment" | "startedAtMs" | "endedAtMs" | "confidence"
    >;

export interface LocalTranscriptionBackend {
  readonly recognize: (input: TranscriptionInput) => Stream.Stream<RecognizedTurn, AiPipelineError>;
}

export class TranscriptionEngine extends Context.Service<
  TranscriptionEngine,
  {
    readonly transcribe: (
      input: TranscriptionInput,
    ) => Stream.Stream<LiveTranscriptEvent, AiPipelineError>;
  }
>()("@pluma/ai-pipeline/TranscriptionEngine") {}

// Only the opportunity for a late refinement expires. The final has already been emitted.
const refinementWindowSize = 64;
const refinementTextBudget = 128 * 1024; // UTF-16 code units, in addition to bounded segment IDs.

export function transcriptionEngineLayer(backend: LocalTranscriptionBackend) {
  return Layer.succeed(TranscriptionEngine, {
    transcribe: (input) =>
      Stream.suspend(() => {
        let sequence = input.firstSequence ?? 0;
        const pending = new Map<string, TranscriptFinal>();
        let retainedText = 0;
        const forget = (id: string) => {
          const previous = pending.get(id);
          if (previous) {
            retainedText -= previous.text.length;
            pending.delete(id);
          }
        };
        const { streamId, encounterId, patientId } = input;
        return backend.recognize(input).pipe(
          Stream.mapEffect((update) => {
            if (update.kind === "refined") {
              const final = pending.get(update.segmentId);
              if (
                !final?.segment ||
                final.segment.speakerId !== update.speakerId ||
                update.revision <= final.segment.revision ||
                update.startedAtMs !== final.startedAtMs ||
                update.endedAtMs !== final.endedAtMs ||
                (update.refinementMeta?.fallbackUsed &&
                  (update.text !== final.text || update.uncertainties.length !== 0))
              )
                return Effect.succeed(null);
              forget(update.segmentId);
              return decodeTranscript({
                ...final,
                kind: "refined",
                segmentId: update.segmentId,
                speakerId: update.speakerId,
                revision: update.revision,
                text: update.text,
                uncertainties: update.uncertainties,
                ...(update.refinementMeta && { refinementMeta: update.refinementMeta }),
                segment: { ...final.segment, revision: update.revision },
              });
            }
            const base = { ...update, streamId, encounterId, patientId, sequence };
            if (update.kind === "interim") return decodeTranscript(base);
            const turnId = TranscriptTurnId.make(`${streamId}:${sequence}`);
            sequence += 1;
            return decodeTranscript({
              ...base,
              turnId,
              diarizationReconciled: false,
              recordedAt: new Date().toISOString(),
            }).pipe(
              Effect.tap((event) =>
                Effect.sync(() => {
                  if (event.kind !== "final" || !event.segment) return;
                  forget(event.segment.id);
                  if (event.text.length > refinementTextBudget) return;
                  while (
                    pending.size >= refinementWindowSize ||
                    retainedText + event.text.length > refinementTextBudget
                  ) {
                    const oldest = pending.keys().next();
                    if (oldest.done) break;
                    forget(oldest.value);
                  }
                  pending.set(event.segment.id, event);
                  retainedText += event.text.length;
                }),
              ),
            );
          }),
          Stream.filter((event) => event !== null),
        );
      }),
  });
}

const decodeLocalTurn = Schema.decodeUnknownEffect(LiveTranscriptEvent);

function decodeTranscript(event: unknown) {
  return decodeLocalTurn(event).pipe(
    Effect.mapError(() => new AiPipelineError({ message: "Evento de transcrição inválido." })),
  );
}

export function reconcileDiarization(
  turns: readonly TranscriptFinal[],
  identifySpeakers: (
    turns: readonly TranscriptFinal[],
    signal: AbortSignal,
  ) => Promise<ReadonlyMap<TranscriptTurnId, TranscriptSpeaker> | null>,
) {
  return Effect.tryPromise({
    try: async (signal) => {
      const speakers = await identifySpeakers(turns, signal);
      if (!speakers) return null;
      return turns.map((turn) => {
        const speaker = speakers.get(turn.turnId);
        if (!speaker || !Schema.is(TranscriptSpeaker)(speaker)) {
          throw new AiPipelineError({ message: "Reconciliação de locutores incompleta." });
        }
        return { ...turn, speaker, diarizationReconciled: true as const };
      });
    },
    catch: () =>
      new AiPipelineError({ message: "Falha ao reconciliar os locutores da transcrição." }),
  });
}
