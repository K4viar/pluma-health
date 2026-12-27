import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DeviceTranscriptOutbox } from "@pluma/contracts/ai/device-execution";
import { bindAudioSender } from "../src/realtime/pcm";

test("a full PCM replay queue preserves the pending device final for stop, not for a rejected frame", async () => {
  const pcm = readFileSync(
    new URL("../../../apps/local-ai/portable/speech-test.pcm", import.meta.url),
  ).subarray(0, 8000);
  const pending = new DeviceTranscriptOutbox();
  const final = {
    kind: "final",
    speaker: "unknown",
    startedAtMs: 0,
    endedAtMs: 250,
    text: "Minha mãe nega febre.",
  } as const;
  const finals: unknown[] = [];
  const frames: number[] = [];
  const stops: unknown[] = [];
  const audio = bindAudioSender({
    connect() {},
    send(message) {
      if (message instanceof Uint8Array) throw Error("Device frame required");
      if (message.type === "audio.device-frame") {
        frames.push(message.sequence);
        finals.push(...message.turns);
      }
      if (message.type === "audio.stop") stops.push(message);
    },
    interrupt() {},
  });
  const start = audio.sender.start({
    execution: "device",
    sampleRateHz: 16000,
    channels: 1,
    encoding: "pcm_s16le",
    frameDurationMs: 250,
    ttlSeconds: 300,
  });
  audio.online();
  const status = audio.sender.getStatus();
  if (status.state !== "starting") throw Error("Audio did not start");
  const { streamId } = status;
  const ack = (lastAckedSequence: number) =>
    audio.receive({ version: 1, type: "audio.ack", payload: { streamId, lastAckedSequence } });
  ack(-1);
  await start;
  try {
    audio.offline();
    for (let i = 0; i < 120; i++) await audio.sender.pushPcmChunk(pcm, pending);
    expect(pending.offer(final)).toBe(true);
    await expect(audio.sender.pushPcmChunk(pcm, pending)).rejects.toThrow("Fila de áudio cheia");
    const stop = audio.sender.stop(pending.drain(), true);
    audio.online();
    ack(-1);
    for (let i = 0; i < 120; i++) ack(i);
    expect(frames).toEqual(Array.from({ length: 120 }, (_, i) => i));
    expect(finals).toEqual([]);
    expect(stops).toEqual([
      { version: 1, type: "audio.stop", streamId, deviceTurns: [final], deviceIncomplete: true },
    ]);
    audio.receive({ version: 1, type: "audio.stopped", payload: { streamId } });
    await stop;
  } finally {
    audio.reset(new Error("Fim do teste."));
  }
});
