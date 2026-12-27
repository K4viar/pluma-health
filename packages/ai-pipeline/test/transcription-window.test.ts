import { expect, test } from "bun:test";
import { Effect, Stream } from "effect";
import { AudioStreamId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import {
  transcriptionEngineLayer,
  TranscriptionEngine,
  type RecognizedTurn,
} from "../src/transcription";

const final = (id: number, text: string): RecognizedTurn => ({
  kind: "final",
  speaker: "unknown",
  segment: { id: "s" + id, speakerId: "v1", revision: 1 },
  text,
  startedAtMs: id * 1000,
  endedAtMs: id * 1000 + 800,
});
const refined = (id: number, text: string): RecognizedTurn => ({
  kind: "refined",
  segmentId: "s" + id,
  speakerId: "v1",
  revision: 2,
  text,
  uncertainties: [],
  startedAtMs: id * 1000,
  endedAtMs: id * 1000 + 800,
});
const scope = () => ({
  streamId: AudioStreamId.make(crypto.randomUUID()),
  encounterId: EncounterId.make(crypto.randomUUID()),
  patientId: PatientId.make(crypto.randomUUID()),
  frames: Stream.empty,
});
test("evicting optional late refinements retains every final, ignores duplicates, and isolates simultaneous streams with reused segment IDs", async () => {
  const a = scope(),
    b = scope();
  const inputA = Array.from({ length: 80 }, (_, i) => final(i, "Anotação sintética " + i));
  const layer = transcriptionEngineLayer({
    recognize: ({ streamId }) =>
      Stream.fromIterable(
        streamId === a.streamId
          ? [...inputA, refined(0, "antiga"), refined(79, "recente"), refined(79, "duplicada")]
          : [final(0, "independente"), refined(0, "verificada")],
      ),
  });
  const [x, y] = await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* TranscriptionEngine;
      return yield* Effect.all(
        [Stream.runCollect(engine.transcribe(a)), Stream.runCollect(engine.transcribe(b))],
        { concurrency: 2 },
      );
    }).pipe(Effect.provide(layer)),
  );
  expect(x.filter((e) => e.kind === "final").map((e) => e.text)).toEqual(inputA.map((e) => e.text));
  expect(x.filter((e) => e.kind === "refined").map((e) => e.text)).toEqual(["recente"]);
  expect(y.map((e) => e.text)).toEqual(["independente", "verificada"]);
  expect(
    x.every(
      (e) =>
        e.patientId === a.patientId && e.encounterId === a.encounterId && e.streamId === a.streamId,
    ),
  ).toBe(true);
  expect(
    y.every(
      (e) =>
        e.patientId === b.patientId && e.encounterId === b.encounterId && e.streamId === b.streamId,
    ),
  ).toBe(true);
});
test("a large recognized final still emits intact without retaining an unbounded pending text cache", async () => {
  const greaterThanBudget = "n".repeat(128 * 1024 + 1);
  const layer = transcriptionEngineLayer({
    recognize: () => Stream.fromIterable([final(0, greaterThanBudget), refined(0, "atrasada")]),
  });
  const events = await Effect.runPromise(
    Effect.gen(function* () {
      const engine = yield* TranscriptionEngine;
      return yield* Stream.runCollect(engine.transcribe(scope()));
    }).pipe(Effect.provide(layer)),
  );
  expect(events.length).toBe(1);
  expect(events[0]?.kind).toBe("final");
  expect(events[0]?.text.length).toBe(greaterThanBudget.length);
});
