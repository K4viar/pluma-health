import { Cause, Effect, Queue, Schema, Stream } from "effect";
import { AiPipelineError, type LocalTranscriptionBackend } from "@medsuite/ai-pipeline";
import {
  DeviceTranscriptTurn,
  DeviceTranscriptionRequest,
  type DeviceExecutionReply,
} from "@medsuite/contracts/ai/device-execution";
import { AudioStreamId, EncounterId, PatientId } from "@medsuite/contracts/primitives/ids";

type Turn = typeof DeviceTranscriptTurn.Type;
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
const maxBufferedBytes = 512 * 1024;

// The worker accepts raw PCM only. No patient/encounter identifiers, local paths,
// or clinician-controlled speaker assignments are accepted by this transport.
export function makeDeviceTranscription(run: Run) {
  type Session = {
    id: string;
    queue: Queue.Queue<Uint8Array, Cause.Done>;
    controller: AbortController;
    sequence: number;
    framesBytes: number;
    turns: Turn[];
    bytes: number;
    failed: boolean;
    finishing: boolean;
    ended: boolean;
    done: Promise<void>;
  };
  let session: Session | undefined;
  const close = async () => {
    const current = session;
    if (!current) return;
    current.controller.abort();
    Queue.shutdownUnsafe(current.queue);
    await current.done;
    session = undefined;
  };
  const drain = (current: Session) => {
    const turns = current.turns;
    current.turns = [];
    current.bytes = 0;
    return turns;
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
        turns: [],
        bytes: 0,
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
              const turn = decodeTurn(raw);
              const bytes = Buffer.byteLength(JSON.stringify(turn));
              if (current.turns.length >= 128 || current.bytes + bytes > maxBufferedBytes)
                throw new Error("Device transcript overflow");
              current.turns.push(turn);
              current.bytes += bytes;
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
          await close();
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
      await close();
      return { ok: true, result: { kind: request.kind } };
    }
    if (current.failed || current.ended) {
      await close();
      return unavailable;
    }
    if (request.kind === "transcription_frame") {
      if (current.finishing || request.sequence !== current.sequence) {
        await close();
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
        await close();
        return invalid;
      }
      if (!Queue.offerUnsafe(current.queue, bytes)) {
        bytes.fill(0);
        return { ok: false, code: "backpressure" };
      }
      current.sequence++;
      current.framesBytes += bytes.length;
      return { ok: true, result: { kind: request.kind, turns: drain(current) } };
    }
    if (request.kind === "transcription_poll")
      return { ok: true, result: { kind: request.kind, turns: drain(current) } };
    current.finishing = true;
    Queue.endUnsafe(current.queue);
    const abort = () => current.controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await current.done;
      return current.failed || signal.aborted
        ? signal.aborted
          ? cancelled
          : unavailable
        : { ok: true, result: { kind: request.kind, turns: drain(current) } };
    } finally {
      signal.removeEventListener("abort", abort);
      await close();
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
