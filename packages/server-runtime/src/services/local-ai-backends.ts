import {
  AiPipelineError,
  D1_CONTEXT_TOKENS,
  createLlamaSystemOneDecisionModel,
  withModelLease,
  type DecisionModel,
  type DeidentifierDetector,
  type DetectedPiiEntity,
  type InjectedModel,
} from "@pluma/ai-pipeline";
import { PiiCategory } from "@pluma/contracts/ai/deidentification";
import type { TelemetryProcess } from "@pluma/contracts/settings";
import type { LocalProvider } from "@pluma/contracts/ai/provider-config";
import { ZdrPolicyViolationError } from "@pluma/contracts/primitives/errors";
import { Context, Effect, Schema, Semaphore } from "effect";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { defaultStoragePath, localDataHome } from "@pluma/shared/local-storage";
import { dirname, join } from "node:path";
import type { GpuScheduler } from "./gpu-scheduler";
import { unloadStrata } from "./strata-gpu-handoff";
import type { OcrInstallation } from "./ocr-backend";
import type { ManagedResources } from "./local-resources";

type SchedulerShape = Context.Service.Shape<typeof GpuScheduler>;

// Spawning Python and importing torch costs seconds and used to run on every
// cold Nemotron acquire. The answer only changes with the installation or the
// driver, so cache it per interpreter (mtime in the key catches in-place
// upgrades) for a bounded window; failures are never cached.
const torchProbeCache = new Map<
  string,
  { readonly expiresAt: number; readonly result: Promise<number> }
>();
const torchProbePositiveTtlMs = 30 * 60_000;
const torchProbeZeroTtlMs = 15_000;

function torchPackageStamp(python: string): string {
  const venvRoot = dirname(dirname(python));
  const candidates = [
    join(venvRoot, "Lib", "site-packages", "torch", "__init__.py"),
    join(venvRoot, "lib", "python3.13", "site-packages", "torch", "__init__.py"),
    join(venvRoot, "lib", "python3.12", "site-packages", "torch", "__init__.py"),
  ];
  for (const candidate of candidates) {
    try {
      const info = statSync(candidate);
      return `${info.mtimeMs}:${info.size}`;
    } catch {
      continue;
    }
  }
  return "none";
}

export function torchVramConfigKey(python: string, vramMib: number, requireBf16 = false) {
  let stamp: string;
  try {
    const info = statSync(python);
    stamp = `${info.mtimeMs}:${info.size}`;
  } catch {
    stamp = "missing";
  }
  return JSON.stringify([
    python,
    stamp,
    torchPackageStamp(python),
    process.env.CUDA_VISIBLE_DEVICES ?? null,
    vramMib,
    requireBf16,
  ]);
}

export function probeTorchVram(python: string, vramMib: number, requireBf16 = false) {
  return Effect.suspend(() => {
    const key = torchVramConfigKey(python, vramMib, requireBf16);
    const cached = torchProbeCache.get(key);
    if (cached && Date.now() < cached.expiresAt)
      return Effect.tryPromise({
        try: () => cached.result,
        catch: (error) =>
          error instanceof Error ? error : new Error("Falha ao verificar PyTorch."),
      });
    const controller = new AbortController();
    const runProbe = async () => {
      const condition = requireBf16
        ? "torch.cuda.is_available() and torch.cuda.is_bf16_supported()"
        : "torch.cuda.is_available()";
      const child = Bun.spawn([python, "-I", "-c", `import torch; print(int(${condition}))`], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
        signal: controller.signal,
        timeout: 30_000,
        killSignal: "SIGKILL",
      });
      const [output, diagnostic, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const result = output.trim();
      if (code !== 0 || (result !== "0" && result !== "1"))
        throw new Error(
          "Não foi possível verificar o dispositivo PyTorch local. " +
            diagnostic.trim().slice(-450),
        );
      return result === "1" ? vramMib : 0;
    };
    const entry = {
      expiresAt: Date.now() + torchProbePositiveTtlMs,
      result: Promise.resolve(0),
    };
    const promise = (async () => {
      try {
        const value = await runProbe();
        // Keep transient 0 MiB probes short-lived so CUDA recovery after sleep/TDR
        // cannot bypass GPU eviction for 30 minutes.
        if (torchProbeCache.get(key) === entry && value === 0) {
          entry.expiresAt = Date.now() + torchProbeZeroTtlMs;
        }
        return value;
      } catch (error) {
        if (torchProbeCache.get(key) === entry) torchProbeCache.delete(key);
        throw error;
      }
    })();
    entry.result = promise;
    torchProbeCache.set(key, entry);
    const abortProbe = controller.abort.bind(controller);
    return Effect.tryPromise({
      try: (signal) => {
        signal.addEventListener("abort", abortProbe, { once: true });
        return promise.finally(() => signal.removeEventListener("abort", abortProbe));
      },
      catch: (error) => (error instanceof Error ? error : new Error("Falha ao verificar PyTorch.")),
    });
  });
}

const OpenMedReady = Schema.Struct({
  type: Schema.Literal("openmed_pii.ready"),
  device: Schema.optionalKey(Schema.Literals(["cpu", "cuda"])),
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
});
const OpenMedResponse = Schema.Struct({
  entities: Schema.Array(
    Schema.Struct({
      text: Schema.String.check(Schema.isMinLength(1)),
      category: PiiCategory,
    }),
  ),
});
const decodeReady = Schema.decodeUnknownResult(Schema.fromJsonString(OpenMedReady));
const decodeResponse = Schema.decodeUnknownSync(OpenMedResponse, { onExcessProperty: "error" });

export type ObserveLocalProcess = (
  component: TelemetryProcess,
  child: {
    readonly pid: number;
    readonly exitCode: number | null;
    readonly exited: Promise<number>;
  },
) => void;

export interface LocalAiRuntimeOptions {
  readonly observeProcess?: ObserveLocalProcess;
  readonly localAiDirectory?: string;
  readonly openMedInstallation?: {
    readonly python: string;
    readonly model: string;
    readonly sidecar: string;
    readonly cwd: string;
  };
  readonly nemotronDirectory?: string;
  readonly llamaServerBinary?: string;
  readonly resolveDecisionInstallation?: () =>
    { binary: string; model: string; cwd: string } | undefined;
  readonly idleUnloadMs?: number;
  readonly ocrPython?: string;
  readonly resolveOcr?: () => OcrInstallation | undefined;
  readonly managedResources?: ManagedResources;
}

export function defaultLocalAiDirectory(): string {
  const fromEnv = process.env.PLUMA_LOCAL_AI_DIR?.trim();
  if (fromEnv) return fromEnv;
  return defaultStoragePath(
    localDataHome(process.platform, process.env, homedir(), join),
    "local-ai",
    join,
    process.platform,
  );
}

export function findPythonBinary(localAiDir: string): string | undefined {
  const rel = process.platform === "win32" ? join("Scripts", "python.exe") : join("bin", "python");
  const candidate = join(localAiDir, "venv", rel);
  return existsSync(candidate) ? candidate : undefined;
}

export function findLlamaServerBinary(localAiDir: string, explicit?: string): string | undefined {
  const envPath = explicit ?? process.env.PLUMA_LLAMA_SERVER_BIN?.trim();
  if (envPath && existsSync(envPath)) return envPath;
  const installed = join(localAiDir, "llama.cpp", "llama-server.exe");
  if (process.platform === "win32" && existsSync(installed)) return installed;
  const fromPath = Bun.which("llama-server");
  if (fromPath) return fromPath;
  const optDir = join(homedir(), ".local", "opt");
  if (!existsSync(optDir)) return undefined;
  try {
    const entries = readdirSync(optDir)
      .filter((name) => name.startsWith("llama.cpp"))
      .toSorted()
      .toReversed();
    for (const entry of entries) {
      const candidate = join(optDir, entry, "llama-server");
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function reserveEphemeralPort(): Promise<number> {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("ok"),
  });
  const port = server.port ?? 0;
  await server.stop(true);
  if (!port) throw new Error("Porta local indisponível.");
  return port;
}

export function stopChild(
  child: Bun.Subprocess<"pipe", "pipe" | "ignore", "pipe" | "ignore"> | undefined,
  graceful = false,
) {
  return Effect.gen(function* () {
    if (!child || child.exitCode !== null) return;
    yield* Effect.tryPromise(async () => child.stdin.end()).pipe(
      Effect.timeoutOption("1 second"),
      Effect.ignore,
    );
    if (graceful) {
      const closed = yield* Effect.promise(() => child.exited).pipe(
        Effect.timeoutOption("2 seconds"),
      );
      if (closed._tag === "Some") return;
    }
    if (process.platform === "win32" && child.exitCode === null) {
      const taskkill = join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "taskkill.exe");
      yield* Effect.tryPromise(async () => {
        await Bun.spawn([taskkill, "/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdout: "ignore",
          stderr: "ignore",
        }).exited;
      }).pipe(Effect.ignore);
    }
    if (child.exitCode !== null) return;
    yield* Effect.try(() => child.kill("SIGTERM")).pipe(Effect.ignore);
    const ended = yield* Effect.promise(() => child.exited).pipe(Effect.timeoutOption("5 seconds"));
    if (ended._tag === "None") {
      yield* Effect.try(() => child.kill("SIGKILL")).pipe(Effect.ignore);
      yield* Effect.promise(() => child.exited).pipe(Effect.timeoutOption("2 seconds"));
    }
  }).pipe(Effect.catch(() => Effect.void));
}

export function makeOpenMedPiiBackend(
  options: LocalAiRuntimeOptions,
  scheduler: SchedulerShape,
): Effect.Effect<DeidentifierDetector | undefined> {
  return Effect.gen(function* () {
    const localAiDir = options.localAiDirectory ?? defaultLocalAiDirectory();
    const installation = () => {
      if (options.openMedInstallation) return options.openMedInstallation;
      const managed = options.managedResources?.resolveOpenMed();
      if (managed) return managed;
      const model = join(localAiDir, "models", "openmed-pii-pt");
      const sidecar = join(localAiDir, "pii_sidecar.py");
      const python = findPythonBinary(localAiDir);
      return python && existsSync(sidecar) && existsSync(join(model, "model.safetensors"))
        ? { python, model, sidecar, cwd: localAiDir }
        : undefined;
    };
    if (!options.managedResources && !installation()) return undefined;

    let active:
      | {
          readonly child: Bun.Subprocess<"pipe", "pipe", "ignore">;
          readonly port: number;
          readonly token: string;
          readonly device: "cpu" | "cuda" | undefined;
        }
      | undefined;

    const unload = () =>
      Effect.gen(function* () {
        const current = active;
        active = undefined;
        yield* stopChild(current?.child);
      });

    const load = () =>
      Effect.gen(function* () {
        if (active && active.child.exitCode === null) return undefined;
        const files = installation();
        if (!files) {
          yield* Effect.fail(new Error("Instale e ative OpenMed PII em Recursos locais."));
          return undefined;
        }
        const token = crypto.randomUUID();
        const child = Bun.spawn([files.python, "-I", "-u", files.sidecar, "--model", files.model], {
          cwd: files.cwd,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "ignore",
          windowsHide: true,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            SYSTEMROOT: process.env.SYSTEMROOT,
            USERPROFILE: process.env.USERPROFILE,
            CUDA_VISIBLE_DEVICES: "",
            PLUMA_PII_DEVICE: "cpu",
            ...(process.env.PLUMA_PII_THREADS && {
              PLUMA_PII_THREADS: process.env.PLUMA_PII_THREADS,
            }),
            HF_HUB_OFFLINE: "1",
            TRANSFORMERS_OFFLINE: "1",
            PLUMA_LOCAL_AI_TOKEN: token,
          },
        });

        options.observeProcess?.("openmed_pii", child);
        const ready = Promise.withResolvers<typeof OpenMedReady.Type>();
        void (async () => {
          let pending = "";
          for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
            pending += chunk;
            const lines = pending.split("\n");
            pending = lines.pop()?.slice(-4096) ?? "";
            for (const line of lines) {
              const event = decodeReady(line);
              if (event._tag === "Success") ready.resolve(event.success);
            }
          }
          ready.reject(new Error("O sidecar OpenMed PII encerrou antes de iniciar."));
        })().catch(() => ready.reject(new Error("O sidecar OpenMed PII falhou ao iniciar.")));

        const info = yield* Effect.tryPromise({
          try: () => ready.promise,
          catch: () => new Error("O modelo OpenMed PII não iniciou."),
        }).pipe(
          Effect.timeout("60 seconds"),
          Effect.onError(() => stopChild(child)),
        );
        active = { child, port: info.port, token, device: info.device };
        return undefined;
      });

    yield* scheduler.register({
      id: "openmed_pii",
      vramMib: 0,
      exclusive: false,
      idleUnloadMs: options.idleUnloadMs ?? 60_000,
      isResident: () =>
        Boolean(active && active.child.exitCode === null && active.child.signalCode === null),
      load,
      unload,
    });

    const detector: DeidentifierDetector = (texts, contextPii, signal, beforeSend) =>
      !installation()
        ? Promise.reject(
            new ZdrPolicyViolationError({
              message: "Ative OpenMed PII em Recursos locais para usar a desidentificação.",
            }),
          )
        : Effect.runPromise(
            scheduler.withLease(
              "openmed_pii",
              Effect.tryPromise({
                try: async (abortSignal): Promise<readonly DetectedPiiEntity[]> => {
                  const current = active;
                  if (!current) throw new Error("OpenMed PII indisponível.");
                  await beforeSend?.(abortSignal);
                  const response = await fetch(`http://127.0.0.1:${current.port}/v1/deidentify`, {
                    method: "POST",
                    proxy: false,
                    headers: {
                      "Content-Type": "application/json",
                      Authorization: `Bearer ${current.token}`,
                    },
                    body: JSON.stringify({ texts, contextPii }),
                    redirect: "error",
                    signal: AbortSignal.any([
                      abortSignal,
                      AbortSignal.timeout(current.device === "cpu" ? 120_000 : 25_000),
                    ]),
                  });
                  if (!response.ok) {
                    await response.body?.cancel();
                    throw new Error(`HTTP ${response.status}`);
                  }
                  return decodeResponse(await response.json()).entities;
                },
                catch: () => new Error("Falha ao executar OpenMed PII local."),
              }),
            ),
            { signal },
          );

    return detector;
  });
}

export function makeD1DecisionBackend(
  options: LocalAiRuntimeOptions,
  scheduler: SchedulerShape,
): Effect.Effect<DecisionModel | undefined> {
  return Effect.gen(function* () {
    const localAiDir = options.localAiDirectory ?? defaultLocalAiDirectory();
    const legacyInstallation = () => {
      const model = join(localAiDir, "models", "d1-2b", "d1-2B-Q8_0.gguf");
      const binary = findLlamaServerBinary(localAiDir, options.llamaServerBinary);
      return binary && existsSync(model) ? { binary, model, cwd: localAiDir } : undefined;
    };
    // The managed "scores" resource uses this same resident backend (60 s
    // idle unload via the scheduler) instead of spawning and killing a
    // llama-server per decide(); the ephemeral path remains only as the
    // installation probe and the no-scheduler fallback.
    const resolveInstallation =
      options.resolveDecisionInstallation ??
      (() => options.managedResources?.resolveDecision() ?? legacyInstallation());
    if (!options.resolveDecisionInstallation && !options.managedResources && !resolveInstallation())
      return undefined;
    // llama-server runs with --parallel 1: serialize decide() calls from up
    // to five clinicians here so queueing is FIFO and each request's timeout
    // only starts when it actually reaches the model.
    const gate = yield* Semaphore.make(1);

    let active:
      | {
          readonly child: Bun.Subprocess<"pipe", "ignore", "ignore">;
          readonly port: number;
          readonly client: DecisionModel;
          readonly model: string;
          readonly binary: string;
        }
      | undefined;

    const unload = () =>
      Effect.gen(function* () {
        const current = active;
        active = undefined;
        yield* stopChild(current?.child);
      });

    const load = () =>
      Effect.gen(function* () {
        const installation = resolveInstallation();
        if (!installation)
          return yield* Effect.fail(
            new AiPipelineError({ message: "Modelo local de decisão indisponível." }),
          );
        const { binary, model: modelPath, cwd } = installation;
        if (
          active &&
          active.child.exitCode === null &&
          active.model === modelPath &&
          active.binary === binary
        )
          return undefined;
        yield* unload();
        const secret = crypto.randomUUID();
        const port = yield* Effect.promise(() => reserveEphemeralPort());
        const binDir = dirname(binary);
        const ldPath = process.env.LD_LIBRARY_PATH
          ? `${binDir}:${process.env.LD_LIBRARY_PATH}`
          : binDir;
        const child = Bun.spawn(
          [
            binary,
            "-m",
            modelPath,
            "--device",
            "none",
            "-ngl",
            "0",
            "-c",
            String(D1_CONTEXT_TOKENS),
            "-b",
            String(D1_CONTEXT_TOKENS),
            "-ub",
            String(D1_CONTEXT_TOKENS),
            "--parallel",
            "1",
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
          ],
          {
            cwd,
            stdin: "pipe",
            stdout: "ignore",
            stderr: "ignore",
            windowsHide: true,
            env: {
              PATH: process.env.PATH,
              SYSTEMROOT: process.env.SYSTEMROOT,
              LLAMA_API_KEY: secret,
              HOME: process.env.HOME,
              CUDA_VISIBLE_DEVICES: process.env.CUDA_VISIBLE_DEVICES,
              LD_LIBRARY_PATH: ldPath,
            },
          },
        );

        options.observeProcess?.("d1_2b", child);
        const waitReady = Effect.tryPromise({
          try: async (signal) => {
            const deadline = Date.now() + 45_000;
            while (Date.now() < deadline) {
              if (signal.aborted) throw new Error("Cancelado.");
              if (child.exitCode !== null) {
                throw new Error(`llama-server encerrou com código ${child.exitCode}.`);
              }
              try {
                // eslint-disable-next-line no-await-in-loop -- Readiness polling checks the previous result before retrying the child process.
                const res = await fetch(`http://127.0.0.1:${port}/health`, {
                  proxy: false,
                  headers: { Authorization: "Bearer " + secret },
                  redirect: "error",
                  signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
                });
                if (res.ok) return;
              } catch {
                if (signal.aborted) throw new Error("Cancelado.", { cause: signal.reason });
              }
              // eslint-disable-next-line no-await-in-loop -- Bound readiness retries with a delay after each failed health check.
              await Bun.sleep(100);
            }
            throw new Error("Tempo esgotado ao iniciar d1-2B.");
          },
          catch: (error) =>
            new AiPipelineError({
              message:
                error instanceof Error ? error.message : "Falha ao iniciar o modelo local d1-2B.",
            }),
        });

        yield* waitReady.pipe(
          Effect.onError(() => stopChild(child)),
          Effect.onInterrupt(() => stopChild(child)),
        );
        const client = createLlamaSystemOneDecisionModel(`http://127.0.0.1:${port}`, {
          batchSize: 24,
          timeoutMs: 60_000,
          contextTokens: D1_CONTEXT_TOKENS,
          headers: { Authorization: "Bearer " + secret },
        });
        active = { child, port, client, model: modelPath, binary };
        return undefined;
      });

    yield* scheduler.register({
      id: "d1_2b",
      vramMib: 0,
      exclusive: false,
      idleUnloadMs: options.idleUnloadMs ?? 60_000,
      isResident: () => {
        const installation = resolveInstallation();
        return Boolean(
          active &&
          active.child.exitCode === null &&
          active.child.signalCode === null &&
          installation &&
          active.model === installation.model &&
          active.binary === installation.binary,
        );
      },
      load,
      unload,
    });

    const decisionModel: DecisionModel = {
      decide: (state, questions, beforeSend) =>
        scheduler
          .withLease(
            "d1_2b",
            Effect.gen(function* () {
              const installation = resolveInstallation();
              if (
                !active ||
                !installation ||
                active.model !== installation.model ||
                active.binary !== installation.binary
              ) {
                return yield* new AiPipelineError({
                  message: "Modelo local de decisão d1-2B indisponível.",
                });
              }
              return yield* gate.withPermits(1)(active.client.decide(state, questions, beforeSend));
            }),
          )
          .pipe(
            Effect.mapError((error) =>
              error instanceof AiPipelineError
                ? error
                : new AiPipelineError({
                    message: "Falha ao consultar o modelo local de decisão d1-2B.",
                  }),
            ),
          ),
    };

    return decisionModel;
  });
}

export function makeHeavyLlmWrapper(
  scheduler: SchedulerShape,
  options: { readonly idleUnloadMs?: number } = {},
) {
  const activeOrigins = new Map<string, string | undefined>();
  const idleUnloadMs = options.idleUnloadMs ?? 90_000;

  const ensureRegistered = () =>
    Effect.gen(function* () {
      yield* scheduler.register({
        id: "heavy_llm",
        // Reservation used for eviction accounting. The catalog recommends
        // 12,000 MiB for the assistant; reserving the full recommendation
        // would exceed the scheduler fallback total and 12 GiB cards, so
        // this stays below it until the real working set is measured on
        // target hardware.
        vramMib: 9600,
        exclusive: true,
        idleUnloadMs,
        load: () => Effect.void,
        unload: () =>
          Effect.promise(async () => {
            await Promise.all(
              [...activeOrigins].map(([origin, key]) => unloadStrata(origin, key, 35_000)),
            );
            activeOrigins.clear();
          }),
      });
    });

  return (config: LocalProvider, model: InjectedModel): InjectedModel => {
    const parsed = URL.parse(config.baseUrl);
    if (!parsed) return model;
    const origin = parsed.origin;
    return withModelLease(model, (signal, work) =>
      Effect.runPromise(
        ensureRegistered().pipe(
          Effect.andThen(
            scheduler.withLease(
              "heavy_llm",
              Effect.tryPromise({
                try: () => {
                  activeOrigins.set(origin, config.apiKey);
                  return Promise.resolve(work());
                },
                catch: (error) => error,
              }),
            ),
          ),
        ),
        { signal },
      ),
    );
  };
}
