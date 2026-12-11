import { AudioStreamId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import type { TranscriptInterim } from "@pluma/contracts/realtime/audio-stream";
import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AudioStagingSink,
  AudioStreamManager,
  AudioStreamManagerLive,
  makeTempFileAudioStagingLayer,
} from "../src";

const streamId = AudioStreamId.make("stream");
const encounterId = EncounterId.make("encounter");
const patientId = PatientId.make("patient");
const config = {
  sampleRateHz: 16000,
  channels: 1,
  encoding: "pcm_s16le",
  frameDurationMs: 250,
  ttlSeconds: 60,
};
const metadata = { streamId, encounterId, patientId, config };

function pcmChunk(length: number, sample: number) {
  const pcm = new Uint8Array(length);
  const view = new DataView(pcm.buffer);
  for (let offset = 0; offset < length; offset += 2) view.setInt16(offset, sample + offset, true);
  return pcm;
}

test.each([
  [250, 8000],
  [500, 16000],
])("stages %i ms frames in order and rejects replays", async (frameDurationMs, frameBytes) => {
  const directory = await mkdtemp(join(tmpdir(), "pluma-audio-test-"));
  try {
    const layer = AudioStreamManagerLive.pipe(
      Layer.provide(makeTempFileAudioStagingLayer(directory)),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const audio = yield* AudioStreamManager;
        const pcm = [
          pcmChunk(frameBytes, -500),
          pcmChunk(frameBytes, -200),
          pcmChunk(frameBytes, 10),
        ] as const;
        function append(sequence: number, data = pcmChunk(frameBytes, 20)) {
          return audio.appendFrame({ streamId, sequence, pcm: data });
        }

        expect(
          yield* audio.startStream({ ...metadata, config: { ...config, frameDurationMs } }),
        ).toEqual({
          lastAckedSequence: -1,
        });
        expect(yield* append(0, pcm[0])).toEqual({ lastAckedSequence: 0 });
        expect(yield* Effect.flip(append(2))).toMatchObject({
          _tag: "AudioStreamSequenceError",
          streamId,
          expectedSequence: 1,
          receivedSequence: 2,
        });
        expect(yield* append(1, pcm[1])).toEqual({ lastAckedSequence: 1 });

        expect(yield* audio.resumeStream(streamId, 1)).toEqual({ lastAckedSequence: 1 });
        expect(yield* Effect.flip(audio.resumeStream(streamId, 3))).toMatchObject({
          _tag: "AudioStreamSequenceError",
          expectedSequence: 2,
          receivedSequence: 3,
        });
        expect(yield* Effect.flip(append(1))).toMatchObject({
          _tag: "AudioStreamSequenceError",
          expectedSequence: 2,
          receivedSequence: 1,
        });
        expect(yield* append(2, pcm[2])).toEqual({ lastAckedSequence: 2 });
        expect(yield* Effect.flip(append(0))).toMatchObject({
          _tag: "AudioStreamSequenceError",
          expectedSequence: 3,
          receivedSequence: 0,
        });

        const interim: TranscriptInterim = {
          kind: "interim",
          streamId,
          encounterId,
          patientId,
          sequence: 0,
          text: "interim-only-sentinel",
          speaker: "clinician",
          startedAtMs: 0,
          updatedAtMs: 10,
        };
        expect(
          yield* Effect.flip(
            audio.validateInterim({
              ...interim,
              encounterId: EncounterId.make("other-encounter"),
            }),
          ),
        ).toMatchObject({ _tag: "ValidationError" });
        yield* audio.validateInterim(interim);

        const read = yield* audio.withStagedAudio(streamId, async (chunks) => {
          const frames: Uint8Array[] = [];
          for await (const chunk of chunks) frames.push(Uint8Array.from(chunk));
          return frames;
        });
        expect(read).toEqual([...pcm]);
        expect(Uint8Array.from(yield* audio.readStagedFrame(streamId, 2))).toEqual(pcm[2]);
        expect(Uint8Array.from(yield* audio.readStagedFrame(streamId, 0))).toEqual(pcm[0]);
        expect(yield* Effect.flip(audio.readStagedFrame(streamId, 3))).toMatchObject({
          _tag: "ValidationError",
        });

        const diskBytes = yield* Effect.promise(async () => {
          const [stagingDir] = await readdir(directory);
          if (!stagingDir) throw new Error("Missing staging directory");
          const files = await readdir(join(directory, stagingDir));
          expect(files).toHaveLength(1);
          const [file] = files;
          if (!file) throw new Error("Missing staging file");
          return readFile(join(directory, stagingDir, file));
        });
        expect(diskBytes.byteLength).toBe(3 * (frameBytes + 28));
        for (const bytes of pcm) expect(diskBytes.includes(Buffer.from(bytes))).toBe(false);
        expect(diskBytes.includes(interim.text)).toBe(false);
        yield* audio.discardStream(streamId);
        expect(yield* Effect.flip(audio.resumeStream(streamId, 3))).toMatchObject({
          _tag: "ValidationError",
        });
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects invalid formats and frame sizes before acknowledging or staging them", async () => {
  const invalidConfigs = [
    { sampleRateHz: 44100 },
    { channels: 2 },
    { encoding: "aac" },
    { frameDurationMs: 249 },
    { frameDurationMs: 501 },
    { ttlSeconds: 0 },
  ];
  await Effect.runPromise(
    Effect.gen(function* () {
      const audio = yield* AudioStreamManager;
      for (const override of invalidConfigs) {
        expect(
          yield* Effect.flip(
            audio.startStream({ ...metadata, config: { ...config, ...override } }),
          ),
        ).toMatchObject({ _tag: "ValidationError" });
      }
      yield* audio.startStream(metadata);
      expect(
        yield* Effect.flip(audio.appendFrame({ streamId, sequence: 0, pcm: new Uint8Array(7999) })),
      ).toMatchObject({ _tag: "ValidationError" });
      expect(yield* audio.resumeStream(streamId, 0)).toEqual({ lastAckedSequence: -1 });
    }).pipe(
      Effect.provide(AudioStreamManagerLive.pipe(Layer.provide(makeTempFileAudioStagingLayer()))),
    ),
  );
});

test("a staging failure leaves its sequence retryable and concurrent retries commit once", async () => {
  const staged: Uint8Array[] = [];
  let failNext = true;
  const sink = Layer.succeed(AudioStagingSink, {
    open: async () => ({
      append: async (pcm) => {
        if (failNext) {
          failNext = false;
          throw new Error("Simulated disk error");
        }
        staged.push(pcm);
      },
      read: async function* () {
        yield* staged;
      },
      discard: async () => {},
    }),
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const audio = yield* AudioStreamManager;
      yield* audio.startStream(metadata);
      const pcm = pcmChunk(8000, -10);
      const frame = { streamId, sequence: 0, pcm };
      expect(yield* Effect.flip(audio.appendFrame(frame))).toMatchObject({
        _tag: "AudioStagingError",
        operation: "append",
      });
      expect(yield* audio.resumeStream(streamId, 0)).toEqual({ lastAckedSequence: -1 });
      const retries = yield* Effect.all(
        [Effect.result(audio.appendFrame(frame)), Effect.result(audio.appendFrame(frame))],
        { concurrency: "unbounded" },
      );
      expect(retries.filter((result) => result._tag === "Success")).toHaveLength(1);
      expect(retries.filter((result) => result._tag === "Failure")).toMatchObject([
        { failure: { _tag: "AudioStreamSequenceError", expectedSequence: 1, receivedSequence: 0 } },
      ]);
      expect(staged).toEqual([pcm]);
    }).pipe(Effect.provide(AudioStreamManagerLive.pipe(Layer.provide(sink)))),
  );
});

test("expiry deletes the disk stage and rejects resumption", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pluma-audio-expiry-test-"));
  try {
    const layer = AudioStreamManagerLive.pipe(
      Layer.provide(makeTempFileAudioStagingLayer(directory)),
      Layer.provideMerge(TestClock.layer()),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const audio = yield* AudioStreamManager;
        yield* audio.startStream({ ...metadata, config: { ...config, ttlSeconds: 1 } });
        yield* TestClock.adjust("1 second");
        expect(yield* Effect.flip(audio.resumeStream(streamId, 0))).toMatchObject({
          _tag: "ValidationError",
        });
        const entries = yield* Effect.promise(() => readdir(directory, { recursive: true }));
        expect(entries).toHaveLength(1);
      }).pipe(Effect.provide(layer)),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
