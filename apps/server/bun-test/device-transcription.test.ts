import { expect, test } from "bun:test";
import { Effect, Stream } from "effect";
import { makeDeviceTranscription } from "../src/device-transcription";

const signal = new AbortController().signal;
const pcm = Buffer.alloc(8000, 1).toString("base64");
const segment = { id: "synthetic-segment", speakerId: "speaker-0", revision: 1 };
const turn = {
  kind: "final",
  speaker: "unknown",
  segment,
  startedAtMs: 0,
  endedAtMs: 250,
  text: "Synthetic speech",
} as const;

test("device speech streams ordered frames and returns diarized segments without clinical IDs", async () => {
  let consumed = 0;
  const speech = makeDeviceTranscription(async (input, emit, abort, ready) => {
    ready();
    await Effect.runPromise(
      Stream.runForEach(input.frames, (frame) =>
        Effect.sync(() => {
          expect(frame.length).toBe(8000);
          consumed++;
        }),
      ).pipe(Effect.andThen(Effect.sync(() => emit(turn)))),
      { signal: abort },
    );
  });
  const sessionId = crypto.randomUUID();
  try {
    expect(await speech.execute({ kind: "transcription_start", sessionId }, signal)).toEqual({
      ok: true,
      result: { kind: "transcription_start" },
    });
    expect(
      await speech.execute({ kind: "transcription_start", sessionId: crypto.randomUUID() }, signal),
    ).toEqual({ ok: false, code: "busy" });
    expect(
      await speech.execute(
        { kind: "transcription_frame", sessionId: crypto.randomUUID(), sequence: 0, pcm },
        signal,
      ),
    ).toEqual({ ok: false, code: "invalid" });
    expect(
      await speech.execute({ kind: "transcription_frame", sessionId, sequence: 0, pcm }, signal),
    ).toEqual({ ok: true, result: { kind: "transcription_frame", turns: [] } });
    expect(
      await speech.execute({ kind: "transcription_frame", sessionId, sequence: 1, pcm }, signal),
    ).toEqual({ ok: true, result: { kind: "transcription_frame", turns: [] } });
    expect(await speech.execute({ kind: "transcription_finish", sessionId }, signal)).toEqual({
      ok: true,
      result: { kind: "transcription_finish", turns: [turn] },
    });
    expect(consumed).toBe(2);
    expect(speech.active).toBe(false);
    expect(await speech.execute({ kind: "transcription_poll", sessionId }, signal)).toEqual({
      ok: false,
      code: "invalid",
    });
  } finally {
    await speech.close();
  }
});

test("backpressure never acknowledges a dropped frame, and cancellation releases the stream", async () => {
  const speech = makeDeviceTranscription(async (_input, _emit, abort, ready) => {
    ready();
    await new Promise<void>((resolve) =>
      abort.addEventListener("abort", () => resolve(), { once: true }),
    );
  });
  const sessionId = crypto.randomUUID();
  try {
    await speech.execute({ kind: "transcription_start", sessionId }, signal);
    for (let sequence = 0; sequence < 32; sequence++) {
      // eslint-disable-next-line no-await-in-loop -- Exercise the bounded sequence and queue in order.
      expect(
        (await speech.execute({ kind: "transcription_frame", sessionId, sequence, pcm }, signal))
          .ok,
      ).toBe(true);
    }
    expect(
      await speech.execute({ kind: "transcription_frame", sessionId, sequence: 32, pcm }, signal),
    ).toEqual({ ok: false, code: "backpressure" });
    expect(
      await speech.execute({ kind: "transcription_frame", sessionId, sequence: 32, pcm }, signal),
    ).toEqual({ ok: false, code: "backpressure" });
    expect(
      await speech.execute({ kind: "transcription_frame", sessionId, sequence: 33, pcm }, signal),
    ).toEqual({ ok: false, code: "invalid" });
    expect(speech.active).toBe(false);
    await speech.execute({ kind: "transcription_start", sessionId }, signal);
    expect(await speech.execute({ kind: "transcription_cancel", sessionId }, signal)).toEqual({
      ok: true,
      result: { kind: "transcription_cancel" },
    });
    expect(speech.active).toBe(false);
  } finally {
    await speech.close();
  }
});

test("invalid native transcript cannot become a successful device result", async () => {
  const speech = makeDeviceTranscription(async (input, emit, abort, ready) => {
    ready();
    await Effect.runPromise(
      Stream.runDrain(input.frames).pipe(
        Effect.andThen(Effect.sync(() => emit({ ...turn, patientId: "unexpected" }))),
      ),
      { signal: abort },
    );
  });
  const sessionId = crypto.randomUUID();
  try {
    await speech.execute({ kind: "transcription_start", sessionId }, signal);
    expect(await speech.execute({ kind: "transcription_finish", sessionId }, signal)).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(speech.active).toBe(false);
  } finally {
    await speech.close();
  }
});
