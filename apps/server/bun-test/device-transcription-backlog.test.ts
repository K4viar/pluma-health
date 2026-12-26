import { expect, test } from "bun:test";
import { DeviceExecutionReply, DeviceTranscriptOutbox } from "@pluma/contracts/ai/device-execution";
import { Schema } from "effect";
import { makeDeviceTranscription } from "../src/device-transcription";

const id = () => crypto.randomUUID();
const final = (i: number) => ({
  kind: "final" as const,
  speaker: "unknown" as const,
  startedAtMs: i,
  endedAtMs: i + 1,
  text: "Fala sintética " + i,
});
const interim = (i: number) => ({
  kind: "interim" as const,
  speaker: "unknown" as const,
  startedAtMs: 0,
  updatedAtMs: i,
  text: "prévia " + i,
  segment: { id: "um", speakerId: "v", revision: i },
});
test("a busy device preserves available finals on overflow and reports an incomplete finish", async () => {
  const wait = Promise.withResolvers<void>(),
    ready = Promise.withResolvers<void>();
  const worker = makeDeviceTranscription(async (_input, emit, _abort, started) => {
    started();
    await wait.promise;
    for (let i = 0; i < 256; i++) emit(interim(i));
    try {
      for (let i = 0; i <= 128; i++) emit(final(i));
    } finally {
      ready.resolve();
    }
  });
  const sessionId = id(),
    signal = new AbortController().signal;
  try {
    expect(await worker.execute({ kind: "transcription_start", sessionId }, signal)).toMatchObject({
      ok: true,
    });
    const finishing = worker.execute({ kind: "transcription_finish", sessionId }, signal);
    wait.resolve();
    await ready.promise;
    const reply = Schema.decodeUnknownSync(DeviceExecutionReply)(await finishing);
    expect(reply.ok).toBe(true);
    if (!reply.ok || reply.result.kind !== "transcription_finish") throw Error("Falta lote final");
    expect(reply.result.incomplete).toBe(true);
    expect(reply.result.turns.map((t) => t.text)).toEqual(
      Array.from({ length: 128 }, (_, i) => final(i).text),
    );
    expect(worker.active).toBe(false);
  } finally {
    wait.resolve();
    await worker.close();
  }
});
test("coalesce previews by segment/revision; never silently discard an accepted final", () => {
  const box = new DeviceTranscriptOutbox();
  expect(box.offer(interim(2))).toBe(true);
  expect(box.offer(interim(1))).toBe(true);
  expect(box.offer(final(0))).toBe(true);
  expect(box.drain().map((x) => x.text)).toEqual(["prévia 2", "Fala sintética 0"]);
  for (let i = 0; i < 128; i++) expect(box.offer(final(i))).toBe(true);
  expect(box.offer(interim(10))).toBe(true);
  expect(box.offer(final(129))).toBe(false);
  expect(box.drain()).toHaveLength(128);
  expect(box.drain()).toHaveLength(0);
});
