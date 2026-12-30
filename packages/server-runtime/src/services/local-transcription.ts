import {
  AiPipelineError,
  type LocalTranscriptionBackend,
  type RecognizedTurn,
} from "@pluma/ai-pipeline";
import type { LocalProvider } from "@pluma/contracts/ai/provider-config";
import type { TranscriptFinal } from "@pluma/clinical-facts/record";
import { TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import { TranscriptSpeaker } from "@pluma/contracts/realtime/audio-stream";
import { Effect, Schema, Stream } from "effect";
import { localEndpoint } from "./ai-settings";

export function wavHeader(bytes: number) {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const encoder = new TextEncoder();
  header.set(encoder.encode("RIFF"), 0);
  view.setUint32(4, 36 + bytes, true);
  header.set(encoder.encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  header.set(encoder.encode("data"), 36);
  view.setUint32(40, bytes, true);
  return header;
}

export function pcmWave(chunks: Iterable<Uint8Array>, bytes: number) {
  const wave = new Uint8Array(44 + bytes);
  wave.set(wavHeader(bytes), 0);
  let offset = 44;
  for (const chunk of chunks) {
    wave.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return wave;
}

async function localAudioRequest(
  provider: LocalProvider,
  path: string,
  wave: Uint8Array<ArrayBuffer>,
  fields: Record<string, string>,
  signal: AbortSignal,
  beforeSend?: (signal: AbortSignal) => Promise<void>,
) {
  const endpoint = localEndpoint(provider.baseUrl);
  endpoint.pathname = endpoint.pathname.replace(/\/$/u, "") + path;
  const body = new FormData();
  body.append("file", new Blob([wave], { type: "audio/wav" }), "audio.wav");
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  if (beforeSend) await beforeSend(signal);
  signal.throwIfAborted();
  return fetch(endpoint, {
    method: "POST",
    proxy: false,
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    redirect: "error",
    ...(provider.apiKey && { headers: { Authorization: `Bearer ${provider.apiKey}` } }),
  });
}

const RecognizedText = Schema.Struct({ text: Schema.String.check(Schema.isMaxLength(8000)) });
export const DiarizedSpeakers = Schema.Array(
  Schema.Struct({
    turnId: TranscriptTurnId,
    speaker: TranscriptSpeaker,
  }),
);

function endpointUnavailable(response: Response) {
  return response.status === 404 || response.status === 501;
}

async function decodeAudioResponse<A>(response: Response, schema: Schema.Decoder<A>) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new AiPipelineError({ message: "Serviço local de áudio indisponível." });
  }
  return Schema.decodeUnknownSync(schema)(await response.json());
}

export async function diarizeLocalAudio(
  provider: LocalProvider,
  wave: Uint8Array<ArrayBuffer>,
  turns: readonly TranscriptFinal[],
  signal: AbortSignal,
) {
  const response = await localAudioRequest(
    provider,
    "/diarization",
    wave,
    {
      turns: JSON.stringify(
        turns.map(({ turnId, startedAtMs, endedAtMs }) => ({ turnId, startedAtMs, endedAtMs })),
      ),
    },
    signal,
  );
  if (endpointUnavailable(response)) {
    await response.body?.cancel();
    return null;
  }
  return decodeAudioResponse(response, DiarizedSpeakers);
}

const bytesPerSecond = 32_000;
const maxTurnBytes = 15 * bytesPerSecond;
const minTurnBytes = 2 * bytesPerSecond;
const pauseBytes = bytesPerSecond / 2;
const quietRms = 350;

function isQuiet(frame: Uint8Array) {
  const samples = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  let sumSquares = 0;
  for (let offset = 0; offset + 1 < samples.byteLength; offset += 2) {
    const sample = samples.getInt16(offset, true);
    sumSquares += sample * sample;
  }
  return sumSquares < (frame.byteLength / 2) * quietRms ** 2;
}

export function whisperBackend(provider: LocalProvider): LocalTranscriptionBackend {
  return {
    recognize: ({ frames, beforeSend }) =>
      Stream.suspend(() => {
        let chunks: Uint8Array[] = [];
        let bytes = 0,
          startedAtMs = 0,
          lastInterimBytes = 0,
          quietBytes = 0;
        let heardSpeech = false;
        let route = "/inference";
        const fields = { response_format: "json", language: "pt", model: provider.model };
        const sentinel = new Uint8Array();
        const transcribe = (final: boolean) =>
          Effect.tryPromise({
            try: async (signal): Promise<RecognizedTurn[]> => {
              const wave = pcmWave(chunks, bytes);
              try {
                let response = await localAudioRequest(
                  provider,
                  route,
                  wave,
                  fields,
                  signal,
                  beforeSend,
                );
                if (route === "/inference" && endpointUnavailable(response)) {
                  await response.body?.cancel();
                  route = "/audio/transcriptions";
                  response = await localAudioRequest(
                    provider,
                    route,
                    wave,
                    fields,
                    signal,
                    beforeSend,
                  );
                }
                const { text } = await decodeAudioResponse(response, RecognizedText);
                const duration = bytes / 32;
                const endedAtMs = startedAtMs + duration;
                const content = text.trim();
                const base = { text: content, speaker: "unknown", startedAtMs } as const;
                if (final) {
                  chunks = [];
                  bytes = 0;
                  lastInterimBytes = 0;
                  quietBytes = 0;
                  heardSpeech = false;
                  startedAtMs = endedAtMs;
                  return content ? [{ ...base, kind: "final", endedAtMs }] : [];
                }
                lastInterimBytes = bytes;
                return content ? [{ ...base, kind: "interim", updatedAtMs: endedAtMs }] : [];
              } finally {
                wave.fill(0);
              }
            },
            catch: () => new AiPipelineError({ message: "Falha no serviço local de transcrição." }),
          });
        return Stream.concat(frames, Stream.succeed(sentinel)).pipe(
          Stream.mapEffect((frame) =>
            Effect.gen(function* () {
              if (frame === sentinel) return bytes ? yield* transcribe(true) : [];
              const completed =
                bytes > 0 && bytes + frame.byteLength > maxTurnBytes ? yield* transcribe(true) : [];
              chunks.push(frame);
              bytes += frame.byteLength;
              if (isQuiet(frame)) quietBytes += frame.byteLength;
              else {
                heardSpeech = true;
                quietBytes = 0;
              }
              if (
                bytes >= maxTurnBytes ||
                (heardSpeech && bytes >= minTurnBytes && quietBytes >= pauseBytes)
              )
                return [...completed, ...(yield* transcribe(true))];
              // Interim previews re-transcribe the whole turn, so space them
              // exponentially as the turn grows (2 s, 4 s, 8 s, ... of audio)
              // instead of every 2 s. The final transcription is unchanged.
              if (
                heardSpeech &&
                bytes - lastInterimBytes >= Math.max(minTurnBytes, lastInterimBytes)
              )
                return [...completed, ...(yield* transcribe(false))];
              return completed;
            }),
          ),
          Stream.flatMap(Stream.fromIterable),
        );
      }),
  };
}
