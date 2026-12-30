import { Cause, Effect, Queue, Schema, Stream } from "effect";
import { AiPipelineError, type LocalTranscriptionBackend } from "@pluma/ai-pipeline";
import {
  DeviceTranscriptTurn,
  DeviceTranscriptOutbox,
  DeviceTranscriptionRequest,
  type DeviceExecutionReply,
} from "@pluma/contracts/ai/device-execution";
import { AudioStreamId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";

type Request = typeof DeviceTranscriptionRequest.Type;
type Source = Parameters<LocalTranscriptionBackend["recognize"]>[0];
type Run = (
  input: Source,
  emit: (turn: unknown) => void,
  signal: AbortSignal,
  ready: () => void,
) => Promise<void>;
const unavailable = { ok: false, code: "unavailable" } as const;
const invalid = { ok: false, code: "invalid" } as const;
const cancelled = { ok: false, code: "cancelled" } as const;
const decodeTurn = Schema.decodeUnknownSync(DeviceTranscriptTurn, { onExcessProperty: "error" });

// The worker accepts raw PCM only. No patient/encounter identifiers, local paths,
// or clinician-controlled speaker assignments are accepted by this transport.
export function makeDeviceTranscription(run: Run) {
  type Session = {
    id: string;
    queue: Queue.Queue<Uint8Array, Cause.Done>;
    controller: AbortController;
    sequence: number;
    framesBytes: number;
    turns: DeviceTranscriptOutbox;
    failed: boolean;
    finishing: boolean;
    ended: boolean;
    done: Promise<void>;
  };
  let session: Session | undefined;
  const close = async (current = session) => {
    if (!current) return;
    current.controller.abort();
    Queue.shutdownUnsafe(current.queue);
    await current.done;
    if (session === current) session = undefined;
  };
  const incomplete = (
    current: Session,
    kind: "transcription_finish" | "transcription_frame" | "transcription_poll",
  ): DeviceExecutionReply => {
    const turns = current.turns.drain().filter((turn) => turn.kind !== "interim");
    return turns.length ? { ok: true, result: { kind, turns, incomplete: true } } : unavailable;
  };
  async function execute(request: Request, signal: AbortSignal): Promise<DeviceExecutionReply> {
    if (signal.aborted) return cancelled;
    if (request.kind === "transcription_start") {
      if (session) return { ok: false, code: "busy" };
      const controller = new AbortController();
      const queue = Effect.runSync(Queue.dropping<Uint8Array, Cause.Done>(32));
      const ready = Promise.withResolvers<boolean>();
      const abort = () => {
        controller.abort();
        ready.resolve(false);
      };
      signal.addEventListener("abort", abort, { once: true });
      const current: Session = {
        id: request.sessionId,
        queue,
        controller,
        sequence: 0,
        framesBytes: 0,
        turns: new DeviceTranscriptOutbox(),
        failed: false,
        finishing: false,
        ended: false,
        done: Promise.resolve(),
      };
      session = current;
      current.done = Promise.resolve()
        .then(() =>
          run(
            {
              streamId: AudioStreamId.make(crypto.randomUUID()),
              encounterId: EncounterId.make(crypto.randomUUID()),
              patientId: PatientId.make(crypto.randomUUID()),
              frames: Stream.fromQueue(queue).pipe(
                Stream.mapError(
                  () => new AiPipelineError({ message: "Invalid device audio stream" }),
                ),
              ),
            },
            (raw) => {
              if (session !== current || controller.signal.aborted || current.ended) return;
              try {
                if (!current.turns.offer(decodeTurn(raw)))
                  throw new Error("Device transcript overflow");
              } catch (error) {
                current.failed = true;
                throw error;
              }
            },
            controller.signal,
            () => ready.resolve(true),
          ),
        )
        .then(
          () => {
            if (!current.finishing) current.failed = true;
            return undefined;
          },
          () => {
            current.failed = true;
            return undefined;
          },
        )
        .finally(() => {
          current.ended = true;
          ready.resolve(false);
          Queue.shutdownUnsafe(queue);
        });
      try {
        if (!(await ready.promise) || signal.aborted || current.failed) {
          await close(current);
          return signal.aborted ? cancelled : unavailable;
        }
        return { ok: true, result: { kind: request.kind } };
      } finally {
        signal.removeEventListener("abort", abort);
      }
    }
    const current = session;
    if (!current || current.id !== request.sessionId) return invalid;
    if (request.kind === "transcription_cancel") {
      await close(current);
      return { ok: true, result: { kind: request.kind } };
    }
    if (current.failed || current.ended) {
      const result = incomplete(current, request.kind);
      await close(current);
      return result;
    }
    if (request.kind === "transcription_frame") {
      if (current.finishing || request.sequence !== current.sequence) {
        await close(current);
        return invalid;
      }
      const bytes = Buffer.from(request.pcm, "base64");
      if (
        bytes.length < 2 ||
        bytes.length > 16000 ||
        bytes.length % 2 !== 0 ||
        bytes.toString("base64") !== request.pcm ||
        current.framesBytes + bytes.length > 230_400_000
      ) {
        bytes.fill(0);
        await close(current);
        return invalid;
      }
      if (!Queue.offerUnsafe(current.queue, bytes)) {
        bytes.fill(0);
        return { ok: false, code: "backpressure" };
      }
      current.sequence++;
      current.framesBytes += bytes.length;
      return { ok: true, result: { kind: request.kind, turns: current.turns.drain() } };
    }
    if (request.kind === "transcription_poll")
      return { ok: true, result: { kind: request.kind, turns: current.turns.drain() } };
    current.finishing = true;
    Queue.endUnsafe(current.queue);
    const abort = () => current.controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await current.done;
      return signal.aborted || current.controller.signal.aborted
        ? cancelled
        : current.failed
          ? incomplete(current, request.kind)
          : { ok: true, result: { kind: request.kind, turns: current.turns.drain() } };
    } finally {
      signal.removeEventListener("abort", abort);
      await close(current);
    }
  }
  return {
    execute,
    close,
    get active() {
      return session !== undefined;
    },
  };
}
