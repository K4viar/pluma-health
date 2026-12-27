import { AudioStreamSequenceError, ValidationError } from "@pluma/contracts/primitives/errors";
import type { AudioStreamId } from "@pluma/contracts/primitives/ids";
import { AudioStreamConfig, type TranscriptInterim } from "@pluma/contracts/realtime/audio-stream";
import { Clock, Context, Effect, Layer, Option, Schedule, Schema, Semaphore } from "effect";
import {
  AudioStagingSink,
  TempFileAudioStagingLive,
  pcmFrameBytes,
  stagingError,
  type AudioStagingError,
  type AudioStreamMetadata,
  type StagedAudio,
} from "./audio-staging";
import type { AudioFrame } from "./protocol";

export interface AudioStreamAck {
  /** -1 before the first frame. The first frame has sequence 0. */
  readonly lastAckedSequence: number;
}

export interface AudioStreamService {
  readonly startStream: (
    input: Omit<AudioStreamMetadata, "config"> & { readonly config: unknown },
  ) => Effect.Effect<AudioStreamAck, ValidationError | AudioStagingError>;
  readonly appendFrame: (
    frame: AudioFrame,
  ) => Effect.Effect<
    AudioStreamAck,
    ValidationError | AudioStagingError | AudioStreamSequenceError
  >;
  /** fromSequence is the first sequence still available in the client's replay buffer. */
  readonly resumeStream: (
    streamId: AudioStreamId,
    fromSequence: number,
  ) => Effect.Effect<AudioStreamAck, ValidationError | AudioStreamSequenceError>;
  readonly validateInterim: (event: TranscriptInterim) => Effect.Effect<void, ValidationError>;
  readonly readStagedFrame: (
    streamId: AudioStreamId,
    sequence: number,
  ) => Effect.Effect<Uint8Array, ValidationError | AudioStagingError>;
  /** Consume the staged audio within the callback's lifetime while appends are paused. */
  readonly withStagedAudio: <A>(
    streamId: AudioStreamId,
    use: (chunks: AsyncIterable<Uint8Array>, signal?: AbortSignal) => Promise<A>,
  ) => Effect.Effect<A, ValidationError | AudioStagingError>;
  /** Consume staged audio synchronously via readSync when available, while appends are paused. */
  readonly withStagedAudioSync?: <A, E, R>(
    streamId: AudioStreamId,
    use: (chunks: Iterable<Uint8Array>) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E | ValidationError | AudioStagingError, R>;
  readonly discardStream: (streamId: AudioStreamId) => Effect.Effect<void, AudioStagingError>;
}

export class AudioStreamManager extends Context.Service<AudioStreamManager, AudioStreamService>()(
  "@pluma/AudioStreamManager",
) {}

interface AudioStreamState {
  readonly metadata: AudioStreamMetadata;
  readonly stage: StagedAudio;
  readonly gate: Semaphore.Semaphore;
  nextSequence: number;
  expiresAt: number;
  discarding: boolean;
}

const decodeConfig = Schema.decodeUnknownEffect(AudioStreamConfig);

function missingStream() {
  return new ValidationError({ message: "Fluxo de áudio indisponível." });
}

function sequenceError(
  streamId: AudioStreamId,
  expectedSequence: number,
  receivedSequence: number,
) {
  return new AudioStreamSequenceError({
    streamId,
    expectedSequence,
    receivedSequence,
    message: "Sequência de áudio inválida.",
  });
}

const makeAudioStreamManager = Effect.gen(function* () {
  const sink = yield* AudioStagingSink;
  const streams = new Map<AudioStreamId, AudioStreamState>();
  const registration = yield* Semaphore.make(1);
  let closing = false;

  function withStream<A, E, R>(
    streamId: AudioStreamId,
    use: (state: AudioStreamState) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | ValidationError, R> {
    return Effect.suspend(() => {
      const state = streams.get(streamId);
      if (!state) return Effect.fail(missingStream());
      return state.gate.withPermits(1)(
        Effect.flatMap(Clock.currentTimeMillis, (now): Effect.Effect<A, E | ValidationError, R> =>
          closing || state.discarding || now >= state.expiresAt
            ? Effect.fail(missingStream())
            : use(state),
        ),
      );
    });
  }

  function discard(state: AudioStreamState) {
    return Effect.gen(function* () {
      if (streams.get(state.metadata.streamId) !== state) return;
      state.discarding = true;
      yield* Effect.tryPromise({
        try: () => state.stage.discard(),
        catch: () => stagingError("discard"),
      });
      streams.delete(state.metadata.streamId);
    }).pipe(Effect.uninterruptible);
  }

  yield* Effect.addFinalizer(() =>
    registration.withPermits(1)(
      Effect.gen(function* () {
        closing = true;
        for (const state of streams.values()) {
          yield* state.gate.withPermits(1)(Effect.ignore(discard(state)));
        }
      }),
    ),
  );

  const expire = Effect.gen(function* () {
    for (const state of streams.values()) {
      yield* state.gate.withPermitsIfAvailable(1)(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (state.discarding || now >= state.expiresAt) yield* Effect.ignore(discard(state));
        }),
      );
    }
  });
  yield* expire.pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped);

  return {
    startStream: (input) =>
      registration.withPermits(1)(
        Effect.gen(function* () {
          if (closing) return yield* missingStream();
          const { streamId, encounterId, patientId } = input;
          if (streams.has(streamId)) {
            return yield* new ValidationError({ message: "Fluxo de áudio já iniciado." });
          }
          const config = yield* decodeConfig(input.config).pipe(
            Effect.mapError(() => new ValidationError({ message: "Formato de áudio inválido." })),
          );
          const metadata = { streamId, encounterId, patientId, config };
          const gate = yield* Semaphore.make(1);
          const stage = yield* Effect.tryPromise({
            try: () => sink.open(metadata),
            catch: () => stagingError("open"),
          });
          const now = yield* Clock.currentTimeMillis;
          streams.set(streamId, {
            metadata,
            gate,
            stage,
            nextSequence: 0,
            expiresAt: now + config.ttlSeconds * 1000,
            discarding: false,
          });
          return { lastAckedSequence: -1 };
        }).pipe(Effect.uninterruptible),
      ),
    appendFrame: (frame) =>
      withStream(frame.streamId, (state) =>
        Effect.gen(function* () {
          const { streamId, sequence } = frame;
          if (!Number.isSafeInteger(sequence) || sequence < 0) {
            return yield* new ValidationError({ message: "Número de sequência inválido." });
          }
          if (sequence !== state.nextSequence) {
            return yield* sequenceError(streamId, state.nextSequence, sequence);
          }
          if (frame.pcm.byteLength !== pcmFrameBytes(state.metadata.config)) {
            return yield* new ValidationError({ message: "Tamanho do quadro de áudio inválido." });
          }
          const pcm = Uint8Array.from(frame.pcm);
          yield* Effect.tryPromise({
            try: () => state.stage.append(pcm),
            catch: () => stagingError("append"),
          });
          const now = yield* Clock.currentTimeMillis;
          state.nextSequence += 1;
          state.expiresAt = now + state.metadata.config.ttlSeconds * 1000;
          return { lastAckedSequence: sequence };
        }).pipe(Effect.uninterruptible),
      ),
    resumeStream: (streamId, fromSequence) =>
      withStream(streamId, (state) =>
        Effect.gen(function* () {
          if (!Number.isSafeInteger(fromSequence) || fromSequence < 0) {
            return yield* new ValidationError({ message: "Número de sequência inválido." });
          }
          if (fromSequence > state.nextSequence) {
            return yield* sequenceError(streamId, state.nextSequence, fromSequence);
          }
          return { lastAckedSequence: state.nextSequence - 1 };
        }),
      ),
    validateInterim: (event) =>
      withStream(event.streamId, ({ metadata }) =>
        event.encounterId === metadata.encounterId && event.patientId === metadata.patientId
          ? Effect.void
          : Effect.fail(new ValidationError({ message: "Vínculo da transcrição inválido." })),
      ),
    readStagedFrame: (streamId, sequence) =>
      withStream<Uint8Array, ValidationError | AudioStagingError, never>(
        streamId,
        ({ stage, nextSequence }) =>
          !Number.isSafeInteger(sequence) || sequence < 0 || sequence >= nextSequence
            ? Effect.fail(missingStream())
            : Effect.tryPromise({
                try: async () => {
                  for await (const frame of stage.read(sequence)) return frame;
                  throw stagingError("read");
                },
                catch: () => stagingError("read"),
              }).pipe(Effect.uninterruptible),
      ),
    withStagedAudio: (streamId, use) =>
      withStream(streamId, (state) =>
        Effect.tryPromise({
          try: (signal) => use(state.stage.read(), signal),
          catch: () => stagingError("read"),
        }),
      ),
    withStagedAudioSync: (streamId, use) =>
      withStream(streamId, (state) => {
        const readSync = state.stage.readSync;
        if (!readSync) return Effect.succeed(Option.none());
        return use(readSync()).pipe(Effect.map(Option.some), Effect.uninterruptible);
      }),
    discardStream: (streamId) =>
      Effect.suspend(() => {
        const state = streams.get(streamId);
        return state ? state.gate.withPermits(1)(discard(state)) : Effect.void;
      }),
  } satisfies AudioStreamService;
});

export const AudioStreamManagerLive = Layer.effect(AudioStreamManager, makeAudioStreamManager);
export const AudioStreamManagerDefault = AudioStreamManagerLive.pipe(
  Layer.provide(TempFileAudioStagingLive),
);
