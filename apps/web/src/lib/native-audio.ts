import type { EncounterRealtimeClient } from "@pluma/client-runtime/realtime";
import { AudioStreamId } from "@pluma/contracts/primitives/ids";
import {
  audioStartTimeoutMs,
  type AudioStreamConfig,
} from "@pluma/contracts/realtime/audio-stream";
import type { DeviceTranscriptTurn } from "@pluma/contracts/ai/device-execution";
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
        frameLimit: number;
        turns: (typeof DeviceTranscriptTurn.Type)[];
        failed: boolean;
        starting: boolean;
      }
    | undefined;
  const cancelRecognition = async (current: NonNullable<typeof active>) => {
    current.abort.abort();
    await executeNative(
      { kind: "transcription_cancel", sessionId: current.id },
      AbortSignal.timeout(5000),
    ).catch(() => undefined);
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
          frameLimit: Math.ceil(audioStartTimeoutMs / config.frameDurationMs),
          turns: [] as (typeof DeviceTranscriptTurn.Type)[],
          failed: false,
          starting: true,
        };
        active = current;
        try {
          const status = await getNativeExecution()?.status();
          current.abort.signal.throwIfAborted();
          if (!status?.enabled || !status.capabilities.transcription)
            throw new Error("Autorize e instale o Nemotron neste computador.");
          current.tail = executeNative(
            { kind: "transcription_start", sessionId: current.id },
            current.abort.signal,
          ).then(
            () => undefined,
            () => {
              current.failed = true;
            },
          );
          current.abort.signal.throwIfAborted();
          await client.audio.start({ ...config, execution: "device" });
          current.abort.signal.throwIfAborted();
          current.starting = false;
        } catch (error) {
          client.audio.abortDevice?.();
          await cancelRecognition(current);
          if (active === current) active = undefined;
          throw error;
        }
        return undefined;
      },
      async pushPcmChunk(pcm) {
        const current = active;
        if (!current) return client.audio.pushPcmChunk(pcm);
        if (!current.failed && current.queued >= current.frameLimit) {
          current.failed = true;
          void cancelRecognition(current);
        }
        const write = client.audio.pushPcmChunk(pcm, current.turns.splice(0));
        if (current.failed) return write;
        const bytes = new Uint8Array(pcm.byteLength);
        if (pcm instanceof Int16Array) {
          const view = new DataView(bytes.buffer);
          for (let i = 0; i < pcm.length; i++) view.setInt16(i * 2, pcm[i]!, true);
        } else bytes.set(pcm);
        current.queued++;
        current.tail = current.tail
          .then(async () => {
            if (current.failed) return undefined;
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
            current.turns.push(...result.turns);
            if (current.turns.length > 128) {
              current.turns.length = 0;
              throw new Error("Limite de trechos da transcrição local atingido.");
            }
            current.sequence++;
            return undefined;
          })
          .catch(() => {
            current.failed = true;
            void cancelRecognition(current);
          })
          .finally(() => {
            current.queued--;
            bytes.fill(0);
          });
        return write;
      },
      async stop() {
        const current = active;
        if (!current) return client.audio.stop();
        if (current.starting) {
          client.audio.abortDevice?.();
          await cancelRecognition(current);
          if (active === current) active = undefined;
          return undefined;
        }
        try {
          await current.tail;
          if (!current.failed) {
            try {
              const result = await executeNative(
                { kind: "transcription_finish", sessionId: current.id },
                current.abort.signal,
              );
              if (result.kind !== "transcription_finish")
                throw new Error("Resposta local inválida.");
              current.turns.push(...result.turns);
            } catch {
              current.failed = true;
              await cancelRecognition(current);
            }
          }
          await client.audio.stop(
            current.failed ? [] : current.turns,
            current.failed ? true : undefined,
          );
        } finally {
          if (active === current) active = undefined;
        }
        return undefined;
      },
    },
  };
}
