import { DeviceTranscriptOutbox } from "@pluma/contracts/ai/device-execution";
import { expect, test } from "bun:test";
import { createClinicalHttpClient, PrescriptionSafetyBlockedError } from "../src";
import { bindAudioSender } from "../src/realtime/pcm";

test("HTTP review preparation distinguishes a safety refusal from a stale chart and guards stale access responses", async () => {
  let epoch = 0;
  const pending = Promise.withResolvers<Response>();
  const client = createClinicalHttpClient("http://localhost", {
    accessEpoch: () => epoch,
    fetch: async () => (await pending.promise).clone(),
  });
  const input = {
    proposalId: "proposal",
    quantities: ["1 caixa"],
    mode: "clinical_record" as const,
    editorScope: {
      kind: "active" as const,
      patientId: "patient",
      consultationId: "encounter",
      expectedEncounterUpdatedAt: "2026-12-01T00:00:00Z",
      expectedDraftRevision: null,
    },
  };
  const attempt = client.prepareRxReview("encounter", input);
  epoch++;
  pending.resolve(
    Response.json({ code: "PrescriptionSafetyBlockedError", error: "Bloqueada." }, { status: 409 }),
  );
  await expect(attempt).rejects.toMatchObject({ _tag: "TransportError", status: 409 });
  await expect(client.prepareRxReview("encounter", input)).rejects.toBeInstanceOf(
    PrescriptionSafetyBlockedError,
  );

  const conflict = createClinicalHttpClient("http://localhost", {
    fetch: async () => Response.json({ error: "Revisão desatualizada." }, { status: 409 }),
  });
  await expect(conflict.prepareRxReview("encounter", input)).rejects.toMatchObject({
    _tag: "TransportError",
    status: 409,
  });
  const invalid = createClinicalHttpClient("http://localhost", {
    fetch: async () => Response.json({ results: [] }),
  });
  await expect(invalid.listEncounterTranscripts("encounter")).rejects.toMatchObject({
    status: 502,
  });
  await expect(invalid.getAcousticUncertaintyAudio("encounter", "u_1")).rejects.toMatchObject({
    status: 502,
  });
  const audioResponse = Promise.withResolvers<Response>();
  const playback = createClinicalHttpClient("https://hub.example.invalid", {
    accessEpoch: () => epoch,
    fetch: async () => audioResponse.promise,
  }).getAcousticUncertaintyAudio("encounter", "u_1");
  epoch++;
  audioResponse.resolve(
    new Response(new Uint8Array(44), { headers: { "Content-Type": "audio/wav" } }),
  );
  await expect(playback).rejects.toMatchObject({ status: 409 });
});

test("PCM rejects overflow without consuming a sequence and rejects pending stop on disposal", async () => {
  const sent: Parameters<Parameters<typeof bindAudioSender>[0]["send"]>[0][] = [];
  const audio = bindAudioSender({
    connect() {},
    send: (message) => {
      sent.push(message);
    },
    interrupt() {},
  });
  const { sender } = audio;
  const start = sender.start();
  audio.online();
  const status = sender.getStatus();
  if (status.state !== "starting") throw new Error("Audio did not start");
  const streamId = status.streamId;
  audio.receive({ version: 1, type: "audio.ack", payload: { streamId, lastAckedSequence: -1 } });
  await start;
  audio.offline();
  await expect(sender.pushPcmChunk(new Uint8Array(7999))).rejects.toThrow("Tamanho");
  for (let index = 0; index < 120; index++) await sender.pushPcmChunk(new Uint8Array(8000));
  expect(sender.getStatus()).toMatchObject({ state: "resuming", queuedFrames: 120 });
  await expect(sender.pushPcmChunk(new Uint8Array(8000))).rejects.toThrow("Fila de áudio cheia");
  audio.online();
  expect(sent.at(-1)).toMatchObject({ type: "audio.resume", fromSequence: 0, streamId });
  audio.receive({ version: 1, type: "audio.ack", payload: { streamId, lastAckedSequence: -1 } });
  const first = sent.at(-1);
  if (!(first instanceof Uint8Array)) throw new Error("PCM replay missing");
  expect(first[0]).toBe(4);
  expect(new DataView(first.buffer, first.byteOffset).getUint32(37)).toBe(0);
  const stop = sender.stop();
  audio.reset(new Error("Conexão descartada."));
  await expect(stop).rejects.toThrow("Conexão descartada.");
  await expect(sender.stop()).rejects.toThrow("Conexão descartada.");
  expect(sender.getStatus()).toEqual({ state: "idle" });
});

type AudioSend = Parameters<typeof bindAudioSender>[0]["send"];

async function startPcm(send: AudioSend, window?: number) {
  const audio = bindAudioSender({ connect() {}, send, interrupt() {} });
  const start = audio.sender.start();
  audio.online();
  const status = audio.sender.getStatus();
  if (status.state !== "starting") throw new Error("Audio did not start");
  const { streamId } = status;
  const ack = (lastAckedSequence: number, maxInFlightFrames?: number) =>
    audio.receive({
      version: 1,
      type: "audio.ack",
      payload: {
        streamId,
        lastAckedSequence,
        ...(maxInFlightFrames !== undefined && { maxInFlightFrames }),
      },
    });
  ack(-1, window);
  await start;
  return { audio, sender: audio.sender, ack, streamId };
}

test("250 ms PCM capture sustains a 750 ms ACK delay without growing its replay backlog", async () => {
  const pending: { sequence: number; due: number }[] = [];
  let now = 0;
  let sent = 0;
  let peak = 0;
  let stopped = false;
  const { audio, sender, ack, streamId } = await startPcm((message) => {
    if (message instanceof Uint8Array) {
      const sequence = new DataView(message.buffer, message.byteOffset).getUint32(37);
      expect(sequence).toBe(sent++);
      pending.push({ sequence, due: now + 750 });
      peak = Math.max(peak, pending.length);
    } else if (message.type === "audio.stop") stopped = true;
  }, 4);
  const pcm = new Uint8Array(8000);
  for (let i = 0; i < 720; i++, now += 250) {
    while (pending[0] && pending[0].due <= now) ack(pending.shift()!.sequence);
    // eslint-disable-next-line no-await-in-loop -- Advance the synthetic capture clock by one frame.
    await sender.pushPcmChunk(pcm);
  }
  expect(sent).toBe(720);
  expect(peak).toBe(3);
  expect(sender.getStatus()).toMatchObject({ queuedFrames: 3, lastAckedSequence: 716 });
  const stop = sender.stop();
  expect(stopped).toBe(false);
  ack(719);
  expect(stopped).toBe(true);
  audio.receive({ version: 1, type: "audio.stopped", payload: { streamId } });
  await stop;
});

test("windowed PCM replays the exact suffix, falls back on a legacy resume and wipes on revocation", async () => {
  const sent: Uint8Array<ArrayBuffer>[] = [];
  const seq: number[] = [];
  const { audio, sender, ack } = await startPcm((message) => {
    if (message instanceof Uint8Array) {
      seq.push(new DataView(message.buffer, message.byteOffset).getUint32(37));
      sent.push(message);
    }
  }, 999);
  const pcm = new Uint8Array(8000).fill(37);
  await Promise.all(Array.from({ length: 10 }, () => sender.pushPcmChunk(pcm)));
  expect(seq).toEqual([0, 1, 2, 3]);
  ack(1);
  ack(1); // Duplicate high-water mark doesn't reopen the window.
  expect(seq).toEqual([0, 1, 2, 3, 4, 5]);
  expect(sent.slice(0, 2).every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
  audio.offline();
  ack(5); // Delayed event is not a resume response.
  audio.online();
  ack(3);
  expect(seq).toEqual([0, 1, 2, 3, 4, 5, 4]);
  ack(4);
  expect(seq.at(-1)).toBe(5);
  const stop = sender.stop();
  audio.reset(new Error("Acesso encerrado."));
  await expect(stop).rejects.toThrow("Acesso encerrado.");
  expect(sent.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
  expect(sender.getStatus()).toEqual({ state: "idle" });
});

test.each(["regression", "unsent", "unsent on resume"])("rejects PCM ACK %s", async (invalid) => {
  const { audio, sender, ack } = await startPcm(() => {}, 2);
  await Promise.all(Array.from({ length: 6 }, () => sender.pushPcmChunk(new Uint8Array(8000))));
  ack(0);
  if (invalid === "unsent on resume") {
    audio.offline();
    audio.online();
  }
  expect(() => ack(invalid === "regression" ? -1 : 3)).toThrow("Confirmação de sequência");
  expect(sender.getStatus()).toEqual({ state: "idle" });
  await expect(sender.stop()).rejects.toThrow("Confirmação de sequência");
});

test("a transport refusal cannot be acknowledged as a delivered PCM frame on resume", async () => {
  const { audio, sender, ack } = await startPcm((message) => !(message instanceof Uint8Array), 4);
  await sender.pushPcmChunk(new Uint8Array(8000));
  audio.offline();
  audio.online();
  expect(() => ack(0, 4)).toThrow("Confirmação de sequência");
  expect(sender.getStatus()).toEqual({ state: "idle" });
});

test("a full PCM replay queue preserves the pending device final for stop, not for a rejected frame", async () => {
  const pcm = new Uint8Array(8000);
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
