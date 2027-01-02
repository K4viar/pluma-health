import type { AudioStreamConfig } from "@pluma/contracts/realtime/audio-stream";
import { DateTimeString } from "@pluma/contracts/schema";
import { Clock, Effect, Exit, Fiber, Schedule, Scope, type ManagedRuntime } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { EncounterRealtimeClient } from "../realtime/encounter";

type ScreenAwakeState = "active" | "unavailable";

interface PcmCapture {
  start(): void;
  stop(): Promise<void>;
  releaseBackground?(): void;
}

export interface VoiceCapturePlatform {
  readonly openMicrophone: (input: {
    readonly signal: AbortSignal;
    readonly onFrame: (frame: Int16Array | Uint8Array) => void;
    readonly onError: (message: string) => void;
  }) => Promise<PcmCapture>;
  readonly keepScreenAwake?: (onState: (state: ScreenAwakeState) => void) => () => void;
}

export interface VoiceCaptureState {
  readonly phase: "idle" | "starting" | "recording" | "stopping";
  readonly error: string | undefined;
  readonly warning: string | undefined;
  readonly queued: number;
  readonly acked: number;
  readonly elapsed: number;
  readonly wakeLock: "idle" | ScreenAwakeState;
  readonly audioLevel: number;
  readonly audioBars: readonly number[];
  readonly silenceSeconds: number;
}

const barCount = 12;
const emptyBars: readonly number[] = Array.from({ length: barCount }, () => 0);

const idleState: VoiceCaptureState = {
  phase: "idle",
  error: undefined,
  warning: undefined,
  queued: 0,
  acked: 0,
  elapsed: 0,
  wakeLock: "idle",
  audioLevel: 0,
  audioBars: emptyBars,
  silenceSeconds: 0,
};
export const idleVoiceCaptureAtom = Atom.make(idleState);
export type VoiceCapture = ReturnType<typeof makeVoiceCapture>;

export function measurePcmVoiceLevel(pcm: Int16Array | Uint8Array): number {
  let sumSquares = 0;
  let sampleCount: number;
  if (pcm instanceof Int16Array) {
    sampleCount = pcm.length;
    for (let i = 0; i < sampleCount; i++) {
      const normalized = (pcm[i] ?? 0) / 32768;
      sumSquares += normalized * normalized;
    }
  } else {
    sampleCount = Math.floor(pcm.byteLength / 2);
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    for (let i = 0; i < sampleCount; i++) {
      const normalized = view.getInt16(i * 2, true) / 32768;
      sumSquares += normalized * normalized;
    }
  }
  if (!sampleCount) return 0;
  const rms = Math.sqrt(sumSquares / sampleCount);
  const boosted = Math.min(1, Math.sqrt(rms) * 2.15);
  return Math.round(boosted * 100) / 100;
}

interface CaptureOperation {
  readonly abort: AbortController;
  readonly writes: Set<Promise<void>>;
  startedAt?: bigint;
  recorder?: PcmCapture;
  closingRecorder?: Promise<void>;
  stop?: Promise<void>;
  releaseWakeLock?: () => void;
  progress?: Fiber.Fiber<void>;
  queuedFrames: number;
  lastVoiceAtMs: number;
  lastPresenceLevelAtMs: number;
  lastPresenceLevel: number;
  bars: number[];
}

function messageFrom(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function elapsedSince(startedAt: bigint): number {
  return Number((Effect.runSync(Clock.monotonicTimeNanos) - startedAt) / 1_000_000_000n);
}

export function makeVoiceCapture(
  atoms: AtomRegistry.AtomRegistry,
  client: Pick<EncounterRealtimeClient, "audio" | "updatePresence">,
  platform: VoiceCapturePlatform,
  runtime: Pick<ManagedRuntime.ManagedRuntime<never, never>, "runFork" | "runSync" | "scope">,
) {
  const scope = runtime.runSync(Scope.fork(runtime.scope));
  const idle = {
    ...idleState,
    wakeLock: platform.keepScreenAwake ? "idle" : "unavailable",
  } as const;
  const state = Atom.make<VoiceCaptureState>(idle);
  const unmount = atoms.mount(state);
  let operation: CaptureOperation | undefined;
  let disposed = false;

  runtime.runSync(
    Scope.addFinalizer(
      scope,
      Effect.promise(async () => {
        disposed = true;
        const current = operation;
        operation = undefined;
        current?.abort.abort();
        current?.progress?.interruptUnsafe();
        current?.releaseWakeLock?.();
        atoms.set(state, idle);
        unmount();
        if (current) {
          await closeRecorder(current)?.catch(() => undefined);
          current.recorder?.releaseBackground?.();
        }
      }),
    ),
  );

  function publish(change: Partial<VoiceCaptureState>) {
    atoms.update(state, (previous) => ({ ...previous, ...change }));
  }

  function reportProgress(current: CaptureOperation) {
    if (operation !== current) return;
    const status = client.audio.getStatus();
    const silenceSeconds =
      current.startedAt === undefined
        ? 0
        : Math.max(0, Math.floor((Date.now() - current.lastVoiceAtMs) / 1000));
    const queued = status.state === "idle" ? 0 : status.queuedFrames;
    const acked = status.state === "idle" ? undefined : status.lastAckedSequence + 1;
    const elapsed = current.startedAt === undefined ? undefined : elapsedSince(current.startedAt);
    const snapshot = atoms.get(state);
    if (
      snapshot.queued === queued &&
      (acked === undefined || snapshot.acked === acked) &&
      (elapsed === undefined ||
        (snapshot.elapsed === elapsed && snapshot.silenceSeconds === silenceSeconds))
    )
      return;
    publish({
      queued,
      ...(acked === undefined ? {} : { acked }),
      ...(elapsed === undefined ? {} : { elapsed, silenceSeconds }),
    });
  }

  function closeRecorder(current: CaptureOperation) {
    const recorder = current.recorder;
    if (recorder) current.closingRecorder ??= Promise.resolve().then(() => recorder.stop());
    return current.closingRecorder;
  }

  function publishPresence(
    partial: Parameters<Pick<EncounterRealtimeClient, "updatePresence">["updatePresence"]>[0],
  ) {
    try {
      client.updatePresence(partial);
    } catch {
      return;
    }
  }

  function finish(current: CaptureOperation, problem?: string): Promise<void> {
    if (operation !== current) return Promise.resolve();
    if (problem) publish({ error: problem });
    if (current.stop) return current.stop;
    current.stop = Promise.resolve().then(async () => {
      if (operation !== current) return undefined;
      const startedAt = current.startedAt;
      try {
        if (startedAt === undefined) current.abort.abort();
        else {
          publish({ elapsed: elapsedSince(startedAt) });
          delete current.startedAt;
        }
        try {
          await closeRecorder(current);
        } catch (failure) {
          if (operation === current)
            publish({ error: messageFrom(failure, "Não foi possível finalizar o microfone.") });
        }
        if (operation !== current) return undefined;
        if (startedAt !== undefined)
          publishPresence({
            isRecordingAudio: false,
            recordingPhase: "stopping",
            recordingStartedAt: null,
            audioLevel: null,
          });
        await Promise.all(current.writes);
        if (operation !== current) return undefined;
        if (startedAt !== undefined || client.audio.getStatus().state !== "idle")
          await client.audio.stop();
        if (operation === current) {
          const status = client.audio.getStatus();
          publish({
            queued: 0,
            acked: current.queuedFrames,
            warning: status.state === "idle" ? status.warning : undefined,
          });
        }
      } catch (failure) {
        if (operation === current)
          publish({ error: messageFrom(failure, "Não foi possível finalizar a gravação.") });
      } finally {
        current.abort.abort();
        current.progress?.interruptUnsafe();
        current.recorder?.releaseBackground?.();
        if (operation === current) {
          operation = undefined;
          publish({
            phase: "idle",
            audioLevel: 0,
            audioBars: emptyBars,
            silenceSeconds: 0,
          });
          publishPresence({
            isRecordingAudio: false,
            recordingPhase: "idle",
            recordingStartedAt: null,
            audioLevel: null,
          });
        }
      }
      return undefined;
    });
    current.releaseWakeLock?.();
    delete current.releaseWakeLock;
    publish({
      phase: "stopping",
      wakeLock: idle.wakeLock,
      audioLevel: 0,
      audioBars: emptyBars,
      silenceSeconds: 0,
    });
    publishPresence({
      isRecordingAudio: false,
      recordingPhase: "stopping",
      recordingStartedAt: null,
      audioLevel: null,
    });
    return current.stop;
  }

  return {
    state,
    async start(config?: AudioStreamConfig) {
      if (disposed || operation) return;
      const nowMs = Date.now();
      const current: CaptureOperation = {
        abort: new AbortController(),
        writes: new Set(),
        queuedFrames: 0,
        lastVoiceAtMs: nowMs,
        lastPresenceLevelAtMs: 0,
        lastPresenceLevel: -1,
        bars: Array.from({ length: barCount }, () => 0),
      };
      operation = current;
      const signal = current.abort.signal;
      atoms.set(state, { ...idle, phase: "starting" });
      publishPresence({
        isRecordingAudio: false,
        recordingPhase: "starting",
        recordingStartedAt: null,
        audioLevel: null,
      });
      current.progress = runtime.runFork(
        Effect.sync(() => reportProgress(current)).pipe(
          Effect.repeat(Schedule.spaced("250 millis")),
          Effect.asVoid,
        ),
      );
      try {
        current.recorder = await platform.openMicrophone({
          signal,
          onError: (problem) => {
            if (!signal.aborted) void finish(current, problem);
          },
          onFrame: (pcm) => {
            if (signal.aborted) return;
            const level = measurePcmVoiceLevel(pcm);
            const now = Date.now();
            if (level >= 0.08) current.lastVoiceAtMs = now;
            current.bars = [...current.bars.slice(1), level];
            if (operation === current && !current.stop) {
              publish({
                audioLevel: level,
                audioBars: current.bars,
                silenceSeconds: Math.max(0, Math.floor((now - current.lastVoiceAtMs) / 1000)),
              });
              if (
                current.startedAt !== undefined &&
                now - current.lastPresenceLevelAtMs >= 450 &&
                (Math.abs(level - current.lastPresenceLevel) >= 0.04 ||
                  now - current.lastPresenceLevelAtMs >= 1500)
              ) {
                current.lastPresenceLevelAtMs = now;
                current.lastPresenceLevel = level;
                publishPresence({
                  isRecordingAudio: true,
                  recordingPhase: "recording",
                  audioLevel: level,
                });
              }
            }
            const write = client.audio.pushPcmChunk(pcm).then(
              () => {
                current.queuedFrames++;
                return undefined;
              },
              (failure: unknown) => {
                if (!signal.aborted)
                  void finish(current, messageFrom(failure, "Não foi possível enviar o áudio."));
              },
            );
            current.writes.add(write);
            void write.then(() => current.writes.delete(write));
          },
        });
        if (signal.aborted || current.stop) {
          await closeRecorder(current);
          return;
        }
        await client.audio.start(config);
        if (signal.aborted || current.stop) return;
        current.startedAt = Effect.runSync(Clock.monotonicTimeNanos);
        current.lastVoiceAtMs = Date.now();
        publish({ phase: "recording", silenceSeconds: 0 });
        publishPresence({
          isRecordingAudio: true,
          recordingPhase: "recording",
          recordingStartedAt: DateTimeString.make(new Date().toISOString()),
          audioLevel: 0,
        });
        current.recorder.start();
        if (!current.stop && !signal.aborted && platform.keepScreenAwake)
          current.releaseWakeLock = platform.keepScreenAwake((wakeLock) => {
            if (operation === current && !current.stop) publish({ wakeLock });
          });
      } catch (failure) {
        if (!signal.aborted)
          await finish(current, messageFrom(failure, "Não foi possível iniciar a gravação."));
      }
    },
    async stop() {
      if (operation) await finish(operation);
    },
    dispose() {
      return Effect.runPromise(Scope.close(scope, Exit.void));
    },
  };
}
