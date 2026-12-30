import {
  AiPipelineError,
  type LocalTranscriptionBackend,
  type RecognizedTurn,
} from "@pluma/ai-pipeline";
import {
  audioStartTimeoutMs,
  Funnel1Config,
  RefinedSegment,
  TranscriptSegment,
} from "@pluma/contracts/realtime/audio-stream";
import { Cause, Context, Effect, Queue, Schema, Semaphore, Stream } from "effect";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  probeTorchVram,
  torchVramConfigKey,
  stopChild,
  type ObserveLocalProcess,
} from "./local-ai-backends";
import type { GpuScheduler } from "./gpu-scheduler";

export const nemotronVramMib = 3500;

export interface NemotronInstallation {
  readonly python: string;
  readonly models: string;
}

export interface NemotronInstallationOptions {
  readonly nemotronDirectory?: string;
  readonly resolveNemotronInstallation?: () => NemotronInstallation | undefined;
}

export function nemotronInstallationFor(options: NemotronInstallationOptions) {
  if (options.resolveNemotronInstallation) return options.resolveNemotronInstallation();
  if (!options.nemotronDirectory) return undefined;
  const python =
    process.platform === "win32" ? join("Scripts", "python.exe") : join("bin", "python");
  return {
    python: join(options.nemotronDirectory, "venv", python),
    models: join(options.nemotronDirectory, "models"),
  };
}

function nemotronModelPaths(models: string) {
  return {
    asr: join(models, "nemotron-3.5-asr-streaming-0.6b"),
    diar: join(models, "Nemotron-3-Diarization"),
  };
}

function hasCheckpointFiles(models: string): boolean {
  return Object.values(nemotronModelPaths(models)).every((model) =>
    ["model_config.yaml", "model_weights.ckpt"].every((file) => existsSync(join(model, file))),
  );
}

export function hasNemotronModels(directory: string): boolean {
  return hasCheckpointFiles(join(directory, "models"));
}

export function hasNemotronInstallation(
  installation: NemotronInstallation | undefined,
): installation is NemotronInstallation {
  return Boolean(
    installation &&
    isAbsolute(installation.python) &&
    isAbsolute(installation.models) &&
    existsSync(installation.python) &&
    hasCheckpointFiles(installation.models),
  );
}

const millisecond = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const transcription = {
  speakerId: TranscriptSegment.fields.speakerId,
  segmentId: TranscriptSegment.fields.id,
  revision: TranscriptSegment.fields.revision,
  text: Schema.NonEmptyString.check(Schema.isMaxLength(8000)),
  startedAtMs: millisecond,
};
const SidecarEvent = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("interim"), ...transcription, updatedAtMs: millisecond }),
  Schema.Struct({ kind: Schema.Literal("final"), ...transcription, endedAtMs: millisecond }),
  Schema.Struct({ kind: Schema.Literal("ready") }),
  Schema.Struct({ kind: Schema.Literal("done") }),
  Schema.Struct({ kind: Schema.Literal("draining") }),
  Schema.Struct({ kind: Schema.Literal("error") }),
]);
const Ready = Schema.Struct({
  type: Schema.Literal("nemotron.ready"),
  device: Schema.optionalKey(Schema.Literals(["cpu", "cuda"])),
  dtype: Schema.optionalKey(Schema.Literals(["float32", "bfloat16"])),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
});
const decodeEvent = Schema.decodeUnknownSync(SidecarEvent);
const decodeRefined = Schema.decodeUnknownResult(
  RefinedSegment.check(
    Schema.makeFilter(({ uncertainties }) =>
      uncertainties.every(
        (item) =>
          (item.status === undefined || item.status === "open") &&
          item.chosenText === undefined &&
          item.noteScope === undefined &&
          item.resolvedAt === undefined &&
          item.promoted === undefined &&
          item.reviewTimeMs === undefined,
      ),
    ),
  ),
  { onExcessProperty: "error" },
);
const decodeStatus = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Union([
      Ready,
      Schema.Struct({
        type: Schema.Literals(["nemotron.error", "nemotron.refinement_error"]),
        stage: Schema.String.check(Schema.isPattern(/^[a-z_]{1,32}$/u)),
        error: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]{1,64}$/u))),
      }),
    ]),
  ),
);
const decodeFunnelConfig = Schema.decodeUnknownResult(Schema.fromJsonString(Funnel1Config), {
  onExcessProperty: "error",
});
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- This Bun-only service needs its authenticated WebSocket overload, hidden by the shared DOM declarations.
const LocalWebSocket = WebSocket as typeof WebSocket & {
  new (url: string, options: Bun.WebSocketOptions): WebSocket;
};
const failure = (message = "A transcrição Nemotron foi interrompida.") =>
  new AiPipelineError({ message });

function launch(installation: NemotronInstallation, sidecarPath: string) {
  const startedAt = performance.now();
  const { asr, diar } = nemotronModelPaths(installation.models);
  const token = crypto.randomUUID();
  const funnel = decodeFunnelConfig(process.env.PLUMA_FUNNEL1_CONFIG ?? "{}");
  if (funnel._tag === "Failure") {
    console.error(JSON.stringify({ type: "nemotron.refinement_error", stage: "configuration" }));
  }
  const tempDir = mkdtempSync(join(tmpdir(), "pluma-nemotron-"));
  const spawn = () =>
    Bun.spawn(
      [installation.python, "-I", "-B", "-u", sidecarPath, "--asr", asr, "--diar", diar],

      {
        cwd: tempDir,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SYSTEMROOT: process.env.SYSTEMROOT,
          USERPROFILE: process.env.USERPROFILE,
          TMPDIR: tempDir,
          TEMP: tempDir,
          TMP: tempDir,
          PLUMA_REFINEMENT_ENABLED:
            funnel._tag === "Success" ? process.env.PLUMA_REFINEMENT_ENABLED : "0",
          PLUMA_FUNNEL1_CONFIG:
            funnel._tag === "Success" ? JSON.stringify(funnel.success) : undefined,
          PLUMA_REFINEMENT_TIMEOUT_MS: process.env.PLUMA_REFINEMENT_TIMEOUT_MS,
          PLUMA_REFINEMENT_DRAIN_MS: process.env.PLUMA_REFINEMENT_DRAIN_MS,
          CUDA_VISIBLE_DEVICES: process.env.CUDA_VISIBLE_DEVICES,
          HF_HUB_OFFLINE: "1",
          TRANSFORMERS_OFFLINE: "1",
          PLUMA_NEMOTRON_TOKEN: token,
        },
      },
    );
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn();
  } catch (error) {
    rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
  void child.exited.then((code) => {
    if (code !== 0)
      console.error(JSON.stringify({ type: "nemotron.error", stage: "process", exitStatus: code }));
    return undefined;
  });
  const ready = Promise.withResolvers<typeof Ready.Type>();
  void (async () => {
    let pending = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop()?.slice(-4096) ?? "";
      for (const line of lines) {
        const event = decodeStatus(line);
        if (event._tag === "Failure") continue;
        if (event.success.type === "nemotron.ready") {
          // Native worker stdout is reserved for the validated request/reply protocol.
          console.error(
            JSON.stringify({
              type: "nemotron.ready",
              startupMs: Math.round(performance.now() - startedAt),
              device: event.success.device,
            }),
          );
          ready.resolve(event.success);
        } else console.error(JSON.stringify(event.success));
      }
    }
    ready.reject(failure("O motor Nemotron não iniciou."));
  })().catch(() => ready.reject(failure("O motor Nemotron não iniciou.")));
  return { child, token, tempDir, ready: ready.promise, installation };
}

function shutdown({ child, tempDir }: ReturnType<typeof launch>) {
  return Effect.gen(function* () {
    yield* stopChild(child, true);
    yield* Effect.try(() => rmSync(tempDir, { recursive: true, force: true })).pipe(Effect.ignore);
  });
}

export function recognizeNemotronFrames(
  port: number,
  token: string,
  frames: Parameters<LocalTranscriptionBackend["recognize"]>[0]["frames"],
  options: {
    strictCompletion?: boolean;
    onConnected?: () => void;
    beforeSend?: (signal: AbortSignal) => Promise<void>;
    beforeFinish?: (signal: AbortSignal) => Promise<void>;
  } = {},
) {
  return Stream.callback<RecognizedTurn, AiPipelineError>(
    (queue) =>
      Effect.gen(function* () {
        const socket = yield* Effect.acquireRelease(
          Effect.try({
            try: () =>
              new LocalWebSocket(`ws://127.0.0.1:${port}/transcribe`, {
                headers: { Authorization: `Bearer ${token}` },
              }),
            catch: () => failure(),
          }),
          (socketLocal) => Effect.sync(() => socketLocal.close()),
        );
        const connected = Promise.withResolvers<boolean>();
        let drain: ReturnType<typeof setTimeout> | undefined;
        let finished = false;
        let finishSent = false;
        const done = () => {
          finished = true;
          clearTimeout(drain);
          Queue.endUnsafe(queue);
        };
        yield* Effect.addFinalizer(() => Effect.sync(() => clearTimeout(drain)));
        const fail = () => {
          connected.resolve(false);
          if (finished) return;
          if (!options.strictCompletion && drain !== undefined) {
            done();
            return;
          }
          finished = true;
          clearTimeout(drain);
          Queue.failCauseUnsafe(queue, Cause.fail(failure()));
        };
        socket.addEventListener("error", fail);
        socket.addEventListener("close", fail);
        socket.addEventListener("message", ({ data }: MessageEvent) => {
          try {
            if (finished) return;
            if (typeof data !== "string" || data.length > 1024 * 1024) {
              fail();
              return;
            }
            const raw: unknown = JSON.parse(data);
            if (
              typeof raw === "object" &&
              raw !== null &&
              "kind" in raw &&
              raw.kind === "refined"
            ) {
              const result = decodeRefined(raw);
              if (result._tag === "Failure") {
                console.error(
                  JSON.stringify({ type: "nemotron.refinement_error", stage: "payload" }),
                );
                if (options.strictCompletion) fail();
                return;
              }
              if (!Queue.offerUnsafe(queue, result.success)) fail();
              return;
            }
            const event = decodeEvent(raw);
            if (event.kind === "ready") {
              connected.resolve(true);
              return;
            }
            if (event.kind === "done") {
              if (options.strictCompletion && !finishSent) fail();
              else done();
              return;
            }
            if (event.kind === "draining") {
              if (options.strictCompletion && !finishSent) {
                fail();
                return;
              }
              drain ??= setTimeout(
                () => {
                  console.error(
                    JSON.stringify({
                      type: "nemotron.refinement_error",
                      stage: "host_drain_timeout",
                    }),
                  );
                  if (options.strictCompletion) fail();
                  else done();
                },
                options.strictCompletion ? 150_000 : 3000,
              );
              return;
            }
            if (event.kind === "error") {
              fail();
              return;
            }
            const { speakerId, segmentId: id, revision, ...turn } = event;
            if (
              !Queue.offerUnsafe(queue, {
                ...turn,
                segment: { speakerId, id, revision },
                speaker: "unknown",
              })
            )
              fail();
          } catch {
            fail();
          }
        });
        const open = yield* Effect.promise(() => connected.promise).pipe(
          Effect.timeoutOption(audioStartTimeoutMs),
        );
        if (open._tag === "None" || !open.value) yield* failure();
        options.onConnected?.();
        const send = (
          value: string | Uint8Array,
          verify: ((signal: AbortSignal) => Promise<void>) | undefined = options.beforeSend,
        ) =>
          Effect.gen(function* () {
            while (socket.readyState === WebSocket.OPEN && socket.bufferedAmount > 262144)
              yield* Effect.sleep("20 millis");
            if (verify) yield* Effect.tryPromise({ try: verify, catch: () => failure() });
            yield* Effect.try({
              try: () => {
                if (socket.readyState !== WebSocket.OPEN) throw failure();
                socket.send(typeof value === "string" ? value : Uint8Array.from(value));
              },
              catch: () => failure(),
            });
          });
        yield* Stream.runForEach(frames, (frame) =>
          send(frame, options.beforeSend).pipe(Effect.ensuring(Effect.sync(() => frame.fill(0)))),
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              finishSent = true;
            }),
          ),
          Effect.andThen(
            send(
              JSON.stringify({ type: "finish", notifyDrain: true }),
              options.beforeFinish ?? options.beforeSend,
            ),
          ),
          Effect.tapError(() => Effect.sync(fail)),
          Effect.forkScoped,
        );
      }),
    { bufferSize: 128, strategy: "dropping" },
  );
}

export const makeNemotronBackend = (
  resolveInstallation: () => NemotronInstallation | undefined,
  sidecarPath: string,
  scheduler?: Context.Service.Shape<typeof GpuScheduler>,
  resolveVramMib: (installation: NemotronInstallation) => Effect.Effect<number, unknown> = (
    installation,
  ) => probeTorchVram(installation.python, nemotronVramMib, true),
  onReady?: (device: typeof Ready.Type) => void,
  observeProcess?: ObserveLocalProcess,
  deviceOptions: {
    idleUnloadMs?: number;
    strictCompletion?: boolean;
    onConnected?: () => void;
  } = {},
) =>
  Effect.gen(function* () {
    const gate = yield* Semaphore.make(1);
    let engine: ReturnType<typeof launch> | undefined;
    let activeSessions = 0;
    const stopEngine = () =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const current = engine;
          engine = undefined;
          if (current) yield* shutdown(current);
        }),
      );
    yield* Effect.addFinalizer(() => stopEngine().pipe(Effect.catch(() => Effect.void)));
    const connect = gate.withPermits(1)(
      Effect.gen(function* () {
        const installation = resolveInstallation();
        if (!hasNemotronInstallation(installation))
          return yield* failure("Instale o motor Nemotron no servidor da clínica.");
        if (
          engine &&
          (engine.installation.python !== installation.python ||
            engine.installation.models !== installation.models)
        ) {
          if (activeSessions > 0)
            return yield* failure("Finalize a captura atual para usar a outra versão do Nemotron.");
          yield* shutdown(engine);
          engine = undefined;
        }
        if (!engine || engine.child.exitCode !== null) {
          engine = yield* Effect.try({
            try: () => {
              const launched = launch(installation, sidecarPath);
              observeProcess?.("nemotron", launched.child);
              return launched;
            },
            catch: () => failure("Instale o motor Nemotron no servidor da clínica."),
          });
        }
        const current = engine;
        const ready = yield* Effect.tryPromise({
          try: () => current.ready,
          catch: () => failure("O motor Nemotron não iniciou."),
        }).pipe(
          Effect.timeout(audioStartTimeoutMs),
          Effect.mapError(() => failure("O motor Nemotron não iniciou.")),
          Effect.tapError(() => shutdown(current)),
        );
        onReady?.(ready);
        activeSessions += 1;
        return { port: ready.port, token: current.token, child: current.child };
      }),
    );
    if (scheduler) {
      yield* scheduler.register({
        id: "nemotron",
        vramMib: nemotronVramMib,
        vramConfigKey: () => {
          const installation = resolveInstallation();
          return hasNemotronInstallation(installation)
            ? JSON.stringify([
                installation.models,
                torchVramConfigKey(installation.python, nemotronVramMib, true),
              ])
            : "missing";
        },
        resolveVramMib: () => {
          const installation = resolveInstallation();
          return hasNemotronInstallation(installation)
            ? resolveVramMib(installation)
            : Effect.succeed(0);
        },
        exclusive: false,
        // Align with the device path: keep the engine resident for 60 s so
        // back-to-back consultations skip the cold start. The scheduler
        // still evicts immediately when the heavy LLM needs the VRAM.
        idleUnloadMs: deviceOptions.idleUnloadMs ?? 60_000,
        isResident: () => engine?.child.exitCode === null && engine.child.signalCode === null,
        load: () => Effect.void,
        unload: () => stopEngine().pipe(Effect.catch(() => Effect.void)),
      });
    }
    return {
      recognize: ({ frames, beforeSend, beforeFinish }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const { port, token, child } = yield* Effect.acquireRelease(
              connect,
              () =>
                Effect.sync(() => {
                  activeSessions -= 1;
                }),
              { interruptible: true },
            );
            return recognizeNemotronFrames(port, token, frames, {
              ...deviceOptions,
              ...(beforeSend && { beforeSend }),
              ...(beforeFinish && { beforeFinish }),
            }).pipe(
              Stream.tapError(() =>
                Effect.promise(() => child.exited).pipe(Effect.timeoutOption("1 second")),
              ),
            );
          }),
        ),
    } satisfies LocalTranscriptionBackend;
  });

export function testNemotronInstallation(
  installation: NemotronInstallation,
  sidecarPath: string,
  input: Parameters<LocalTranscriptionBackend["recognize"]>[0],
) {
  return Effect.scoped(
    Effect.gen(function* () {
      let device: typeof Ready.Type | undefined;
      const backend = yield* makeNemotronBackend(
        () => installation,
        sidecarPath,
        undefined,
        undefined,
        (ready) => {
          device = ready;
        },
      );
      const turns = yield* Stream.runCollect(backend.recognize(input));
      if (!turns.some((turn) => turn.kind === "final" && turn.text.trim()))
        yield* failure("O teste do Nemotron não produziu uma transcrição final.");
      return device;
    }),
  );
}
