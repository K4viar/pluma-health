import type { EncounterRealtimeClient } from "@medsuite/client-runtime/realtime";
import { AudioStreamId } from "@medsuite/contracts/primitives/ids";
import type { AudioStreamConfig } from "@medsuite/contracts/realtime/audio-stream";
import { executeNative, getNativeExecution } from "./native-execution";

const defaults: AudioStreamConfig = {
  sampleRateHz: 16000,
  channels: 1,
  encoding: "pcm_s16le",
  frameDurationMs: 250,
  ttlSeconds: 300,
};

// An explicitly selected native recording never silently falls back to server inference.
// Audio still follows the established encrypted staging/review/archive workflow.
export function withNativeAudio(
  client: EncounterRealtimeClient,
  selected: () => boolean,
): EncounterRealtimeClient {
  let active:
    | {
        id: string;
        abort: AbortController;
        sequence: number;
        tail: Promise<void>;
        queued: number;
        failed: boolean;
        starting: boolean;
      }
    | undefined;
  const abort = async (current: NonNullable<typeof active>) => {
    current.abort.abort();
    client.audio.abortDevice?.();
    await executeNative(
      { kind: "transcription_cancel", sessionId: current.id },
      AbortSignal.timeout(5000),
    ).catch(() => undefined);
    if (active === current) active = undefined;
  };
  return {
    ...client,
    audio: {
      getStatus: () =>
        active?.starting
          ? {
              state: "starting",
              streamId: AudioStreamId.make(active.id),
              lastAckedSequence: -1,
              queuedFrames: 0,
            }
          : client.audio.getStatus(),
      async start(config = defaults) {
        if (!selected()) return client.audio.start(config);
        if (active) throw new Error("Já existe uma captura local.");
        const current = {
          id: crypto.randomUUID(),
          abort: new AbortController(),
          sequence: 0,
          tail: Promise.resolve(),
          queued: 0,
          failed: false,
          starting: true,
        };
        active = current;
        try {
          const status = await getNativeExecution()?.status();
          current.abort.signal.throwIfAborted();
          if (!status?.enabled || !status.capabilities.transcription)
            throw new Error("Autorize e instale o Nemotron neste computador.");
          await executeNative(
            { kind: "transcription_start", sessionId: current.id },
            current.abort.signal,
          );
          current.abort.signal.throwIfAborted();
          await client.audio.start({ ...config, execution: "device" });
          current.abort.signal.throwIfAborted();
          current.starting = false;
        } catch (error) {
          await abort(current);
          throw error;
        }
        return undefined;
      },
      async pushPcmChunk(pcm) {
        const current = active;
        if (!current) return client.audio.pushPcmChunk(pcm);
        if (current.failed || current.queued >= 120) {
          current.failed = true;
          throw new Error("Fila local de áudio cheia.");
        }
        const bytes = new Uint8Array(pcm.byteLength);
        if (pcm instanceof Int16Array) {
          const view = new DataView(bytes.buffer);
          for (let i = 0; i < pcm.length; i++) view.setInt16(i * 2, pcm[i]!, true);
        } else bytes.set(pcm);
        current.queued++;
        const task = current.tail.then(async () => {
          if (current.failed) throw new Error("Captura local interrompida.");
          const result = await executeNative(
            {
              kind: "transcription_frame",
              sessionId: current.id,
              sequence: current.sequence,
              pcm: bytes.toBase64(),
            },
            current.abort.signal,
          );
          if (result.kind !== "transcription_frame") throw new Error("Resposta local inválida.");
          await client.audio.pushPcmChunk(bytes, result.turns);
          current.sequence++;
          return undefined;
        });
        current.tail = task.catch(() => {
          current.failed = true;
        });
        try {
          await task;
        } finally {
          current.queued--;
          bytes.fill(0);
        }
        return undefined;
      },
      async stop() {
        const current = active;
        if (!current) return client.audio.stop();
        if (current.starting) {
          await abort(current);
          return undefined;
        }
        try {
          await current.tail;
          if (current.failed) throw new Error("Captura local interrompida.");
          const result = await executeNative(
            { kind: "transcription_finish", sessionId: current.id },
            current.abort.signal,
          );
          if (result.kind !== "transcription_finish") throw new Error("Resposta local inválida.");
          await client.audio.stop(result.turns);
        } catch (error) {
          await abort(current);
          throw error;
        } finally {
          if (active === current) active = undefined;
        }
        return undefined;
      },
    },
  };
}
