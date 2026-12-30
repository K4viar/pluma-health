import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ClinicalEvaluateOptions, NativeClinicalEngineAdapter } from "./types";
import { withAbort } from "./withAbort";

const RPC_TIMEOUT_MS = 5_000;
const SHUTDOWN_TIMEOUT_MS = 1_000;

type LeanRequest =
  | { op: "info" | "catalog" }
  | { op: "spec"; calculatorId: string }
  | { op: "evaluate"; calculatorId: string; inputJson: string };

export class LeanNativeRpcError extends Error {
  constructor(
    readonly code: string,
    readonly reason: string,
  ) {
    super(reason);
  }
}

export class LeanNativeQueueFullError extends LeanNativeRpcError {
  constructor(reason = "Fila do motor de calculadoras lotada. Tente novamente em instantes.") {
    super("ENGINE_OVERLOADED", reason);
    this.name = "LeanNativeQueueFullError";
  }
}

export interface LeanNativeWorkerOptions {
  readonly maxPendingRequests?: number;
}

const DEFAULT_MAX_PENDING_REQUESTS = 64;

function clampMaxPendingRequests(limit: number): number {
  return Number.isFinite(limit)
    ? Math.min(512, Math.max(1, Math.trunc(limit)))
    : DEFAULT_MAX_PENDING_REQUESTS;
}

function resolveDefaultBinaryPath(): string {
  const envPath = process.env["MEDCALC_LEAN_BIN"];
  if (envPath) return path.resolve(envPath);
  const executable = process.platform === "win32" ? "medcalc_native.exe" : "medcalc_native";
  const adjacent = path.resolve(path.dirname(process.execPath), executable);
  if (Bun.isStandaloneExecutable) return adjacent;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoBuilt = path.resolve(
    here,
    "../../../../formal/medcalc-lean/.lake/build/bin",
    executable,
  );
  const cwdBuilt = path.resolve("formal/medcalc-lean/.lake/build/bin", executable);
  return [repoBuilt, adjacent, cwdBuilt].find(existsSync) ?? adjacent;
}

async function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function startLeanProcess(binaryPath: string) {
  const child = Bun.spawn([binaryPath, "--serve"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  child.unref();
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let remainder = "";

  async function readResponseLine(): Promise<string> {
    const existingNewline = remainder.indexOf("\n");
    if (existingNewline !== -1) {
      const line = remainder.slice(0, existingNewline);
      remainder = remainder.slice(existingNewline + 1);
      return line;
    }
    const parts = remainder ? [remainder] : [];
    remainder = "";
    while (true) {
      // eslint-disable-next-line no-await-in-loop -- The next chunk completes the current ordered Lean protocol response.
      const chunk = await reader.read();
      if (chunk.done)
        throw new Error("Processo nativo Lean encerrou inesperadamente durante a avaliação.");
      const text = decoder.decode(chunk.value, { stream: true });
      const newline = text.indexOf("\n");
      if (newline !== -1) {
        parts.push(text.slice(0, newline));
        remainder = text.slice(newline + 1);
        return parts.join("");
      }
      parts.push(text);
    }
  }

  return { child, reader, readResponseLine };
}

type LeanProcess = ReturnType<typeof startLeanProcess>;

async function stopLeanProcess({ child, reader }: LeanProcess, graceful: boolean): Promise<void> {
  try {
    if (graceful && child.exitCode === null) {
      await child.stdin.end();
      await withTimeout(
        child.exited,
        SHUTDOWN_TIMEOUT_MS,
        "Tempo de encerramento do núcleo Lean excedido.",
      );
    }
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    const code = await child.exited;
    await reader.cancel().catch(() => {});
    if (graceful) {
      process.stdout.write(
        JSON.stringify({
          type: "medcalc-native.exited",
          pid: child.pid,
          code,
          signal: child.signalCode,
        }) + "\n",
      );
    }
  }
}

export class PersistentLeanNativeWorker {
  private readonly binaryPath: string;
  private readonly maxPendingRequests: number;
  private running: LeanProcess | null = null;
  private queue: Promise<void> = Promise.resolve();
  private nextId = 1;
  private pendingRequests = 0;
  private closing: Promise<void> | null = null;

  constructor(
    binaryPath = resolveDefaultBinaryPath(),
    {
      maxPendingRequests = Number(process.env["MEDCALC_LEAN_MAX_QUEUE"] || NaN),
    }: LeanNativeWorkerOptions = {},
  ) {
    this.binaryPath = binaryPath;
    this.maxPendingRequests = clampMaxPendingRequests(maxPendingRequests);
  }

  get load(): number {
    return this.pendingRequests;
  }

  get maxQueueDepth(): number {
    return this.maxPendingRequests;
  }

  private ensureStarted(): LeanProcess {
    if (this.closing) throw new Error("O núcleo Lean nativo foi encerrado.");
    if (this.running?.child.exitCode === null) return this.running;
    if (!existsSync(this.binaryPath)) {
      const recovery = Bun.isStandaloneExecutable
        ? "Restaure o arquivo do motor Lean distribuído com o servidor."
        : 'Execute "bun run lean:verify -- --check-only" antes de iniciar o runtime nativo.';
      throw new Error(`Binário nativo Lean não encontrado em "${this.binaryPath}". ${recovery}`);
    }
    if (this.running) void this.running.reader.cancel().catch(() => {});
    this.running = startLeanProcess(this.binaryPath);
    return this.running;
  }

  private async runRpc(payload: LeanRequest): Promise<unknown> {
    const id = this.nextId++;
    const line = JSON.stringify({ id, ...payload });
    const running = this.ensureStarted();

    const exchange = async () => {
      await running.child.stdin.write(`${line}\n`);
      await running.child.stdin.flush();
      const result: unknown = JSON.parse(await running.readResponseLine());
      if (
        typeof result !== "object" ||
        result === null ||
        !("id" in result) ||
        (result.id !== id && result.id !== null)
      ) {
        throw new Error("Resposta inesperada do processo nativo Lean.");
      }
      if (
        "ok" in result &&
        result.ok === false &&
        "code" in result &&
        typeof result.code === "string" &&
        "reason" in result &&
        typeof result.reason === "string"
      ) {
        throw new LeanNativeRpcError(result.code, result.reason);
      }
      if (result.id === id && "result" in result) return result.result;
      throw new Error("Resposta inesperada do processo nativo Lean.");
    };

    try {
      return await withTimeout(
        exchange(),
        RPC_TIMEOUT_MS,
        "Tempo de resposta do núcleo Lean nativo excedido.",
      );
    } catch (error: unknown) {
      if (!(error instanceof LeanNativeRpcError) && this.running === running) {
        this.running = null;
        await stopLeanProcess(running, false);
      }
      throw error;
    }
  }

  async request(payload: LeanRequest, options?: ClinicalEvaluateOptions): Promise<unknown> {
    const { signal } = options ?? {};
    signal?.throwIfAborted();
    if (this.closing) throw new Error("O núcleo Lean nativo foi encerrado.");
    if (this.pendingRequests >= this.maxPendingRequests) {
      throw new LeanNativeQueueFullError();
    }
    this.pendingRequests += 1;
    let queued: LeanRequest | null = payload;
    let started = false;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.pendingRequests -= 1;
    };
    const onAbort = () => {
      if (!started) {
        queued = null;
        release();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const exchange = this.queue.then(() => {
      signal?.removeEventListener("abort", onAbort);
      signal?.throwIfAborted();
      const request = queued;
      queued = null;
      if (!request) throw new Error("Avaliação clínica cancelada.");
      started = true;
      return this.runRpc(request);
    });
    this.queue = exchange.then(
      () => release(),
      () => release(),
    );
    try {
      return await withAbort(exchange, signal);
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (!started) {
        queued = null;
        release();
      }
    }
  }

  dispose(): Promise<void> {
    if (!this.closing) {
      const running = this.running;
      this.running = null;
      const stopped = running ? stopLeanProcess(running, true).catch(() => {}) : Promise.resolve();
      this.closing = Promise.all([stopped, this.queue]).then(() => undefined);
    }
    return this.closing;
  }
}

function nativePoolSize(size: number): number {
  const fallback = Math.min(4, Math.max(2, availableParallelism()));
  return Number.isFinite(size) ? Math.min(16, Math.max(1, Math.trunc(size))) : fallback;
}

export class PersistentLeanNativePool {
  private readonly workers: readonly PersistentLeanNativeWorker[];
  private closing: Promise<void> | null = null;

  constructor({
    size = Number(process.env["MEDCALC_LEAN_POOL_SIZE"] || NaN),
    binaryPath,
    maxPendingPerWorker = Number(process.env["MEDCALC_LEAN_MAX_QUEUE"] || NaN),
  }: { size?: number; binaryPath?: string; maxPendingPerWorker?: number } = {}) {
    const clampedQueue = clampMaxPendingRequests(maxPendingPerWorker);
    this.workers = Array.from(
      { length: nativePoolSize(size) },
      () => new PersistentLeanNativeWorker(binaryPath, { maxPendingRequests: clampedQueue }),
    );
  }

  get size(): number {
    return this.workers.length;
  }

  get pendingCount(): number {
    return this.workers.reduce((sum, worker) => sum + worker.load, 0);
  }

  get maxQueueDepth(): number {
    return this.workers.reduce((sum, worker) => sum + worker.maxQueueDepth, 0);
  }

  async request(payload: LeanRequest, options?: ClinicalEvaluateOptions): Promise<unknown> {
    options?.signal?.throwIfAborted();
    if (this.closing) throw new Error("O núcleo Lean nativo foi encerrado.");
    const worker = this.workers.reduce((leastLoaded, candidate) =>
      candidate.load < leastLoaded.load ? candidate : leastLoaded,
    );
    return worker.request(payload, options);
  }

  dispose(): Promise<void> {
    return (this.closing ??= Promise.all(this.workers.map((worker) => worker.dispose())).then(
      () => undefined,
    ));
  }
}

export function createNativeLeanEngineAdapter(
  worker: Pick<
    PersistentLeanNativeWorker,
    "request" | "dispose"
  > = new PersistentLeanNativeWorker(),
): NativeClinicalEngineAdapter {
  return {
    runtime: "lean-native",

    async preload(options) {
      await worker.request({ op: "info" }, options);
    },

    async evaluate(calculatorId, input, options) {
      return worker.request(
        { op: "evaluate", calculatorId, inputJson: JSON.stringify(input ?? null) },
        options,
      );
    },

    evaluateJson(calculatorId, inputJson, options) {
      return worker.request({ op: "evaluate", calculatorId, inputJson }, options);
    },

    getCatalog() {
      return worker.request({ op: "catalog" });
    },

    getCalculatorSpec(calculatorId) {
      return worker.request({ op: "spec", calculatorId });
    },

    getEngineInfo(options) {
      return worker.request({ op: "info" }, options);
    },

    dispose() {
      return worker.dispose();
    },
  };
}

export const leanEngineAdapter = createNativeLeanEngineAdapter();
