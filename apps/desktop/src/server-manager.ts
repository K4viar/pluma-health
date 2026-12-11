import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Schema } from "effect";
import { NativeServerReadySchema } from "@pluma/contracts/native-auth";
import { buildServerCliArgs, type DesktopServerConfig } from "./config";

export interface DesktopServerReady {
  readonly origin: string;
  readonly port?: number;
}

export interface DesktopServerLaunchSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

export interface DesktopServerManagerOptions {
  readonly packaged: boolean;
  readonly resourcesPath?: string;
  readonly repoRoot?: string;
  readonly bunExecutable?: string;
  readonly config?: DesktopServerConfig;
  readonly startupTimeoutMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly onUnexpectedExit?: (details: {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }) => void;
}

const DEFAULT_STARTUP_TIMEOUT_MS = 20_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 60_000;
const MAX_STDERR_BYTES = 4_096;

export function resolveServerLaunchSpec(
  options: Pick<
    DesktopServerManagerOptions,
    "packaged" | "resourcesPath" | "repoRoot" | "bunExecutable" | "config"
  >,
): DesktopServerLaunchSpec {
  const baseArgs = [
    "--desktop-shell",
    "--no-open",
    "--shutdown-on-stdin-close",
    ...buildServerCliArgs(options.config ?? {}),
  ];

  if (options.packaged) {
    if (!options.resourcesPath) {
      throw new Error("Diretório de recursos do aplicativo não informado.");
    }
    const serverDir = resolve(options.resourcesPath, "server");
    const serverBinary = join(
      serverDir,
      process.platform === "win32" ? "pluma-health.exe" : "pluma-health",
    );
    const leanBinary = join(
      serverDir,
      process.platform === "win32" ? "medcalc_native.exe" : "medcalc_native",
    );
    if (!existsSync(serverBinary)) {
      throw new Error(`Executável do servidor não encontrado em "${serverBinary}".`);
    }
    if (!existsSync(leanBinary)) {
      throw new Error(`Motor clínico Lean nativo não encontrado em "${leanBinary}".`);
    }
    return {
      command: serverBinary,
      args: baseArgs,
      cwd: serverDir,
    };
  }

  const repoRoot = resolve(options.repoRoot ?? process.cwd());
  const serverEntry = join(repoRoot, "apps", "server", "src", "server.ts");
  if (!existsSync(serverEntry)) {
    throw new Error(`Entrada do servidor não encontrada em "${serverEntry}".`);
  }
  return {
    command: options.bunExecutable ?? "bun",
    args: [serverEntry, ...baseArgs],
    cwd: repoRoot,
  };
}

function parseReadyLine(line: string): DesktopServerReady | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const decoded = Schema.decodeUnknownResult(NativeServerReadySchema)(parsed);
  if (decoded._tag !== "Success") return null;
  const origin = decoded.success.origin;
  const parsedPort = decoded.success.port ?? Number(new URL(origin).port || NaN);
  return {
    origin,
    ...(Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? { port: parsedPort }
      : {}),
  };
}

export class DesktopServerManager {
  private readonly options: DesktopServerManagerOptions;
  private child: ChildProcess | null = null;
  private readyInfo: DesktopServerReady | null = null;
  private stopping: Promise<void> | null = null;
  private startPromise: Promise<DesktopServerReady> | null = null;

  constructor(options: DesktopServerManagerOptions) {
    this.options = options;
  }

  get ready(): DesktopServerReady | null {
    return this.readyInfo;
  }

  get isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
  }

  start(): Promise<DesktopServerReady> {
    if (this.stopping) {
      return Promise.reject(new Error("O servidor embutido já está sendo encerrado."));
    }

    if (this.readyInfo) return Promise.resolve(this.readyInfo);
    if (this.startPromise) return this.startPromise;
    const spec = resolveServerLaunchSpec(this.options);
    const startupTimeoutMs = this.options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;

    this.startPromise = new Promise<DesktopServerReady>((resolveReady, rejectReady) => {
      const child = spawn(spec.command, [...spec.args], {
        cwd: spec.cwd,
        env: this.options.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      this.child = child;

      let settled = false;
      let stderrTail = "";
      const stdout = child.stdout;
      const stderr = child.stderr;
      stdout?.pipe(process.stdout, { end: false });
      const reader = stdout ? createInterface({ input: stdout }) : null;

      const finish = (
        outcome: { ok: true; value: DesktopServerReady } | { ok: false; error: Error },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reader?.close();
        if (outcome.ok) {
          this.readyInfo = outcome.value;
          resolveReady(outcome.value);
        } else {
          this.startPromise = null;
          rejectReady(outcome.error);
        }
      };

      const timer = setTimeout(() => {
        if (settled) return;
        void this.stop().finally(() => {
          finish({
            ok: false,
            error: new Error(
              "Tempo limite excedido ao aguardar inicialização do servidor embutido.",
            ),
          });
        });
      }, startupTimeoutMs);

      stderr?.on("data", (chunk: Buffer | string) => {
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        stderrTail = (stderrTail + text).slice(-MAX_STDERR_BYTES);
      });

      reader?.on("line", (line) => {
        const ready = parseReadyLine(line);
        if (ready) {
          finish({ ok: true, value: ready });
        }
      });

      child.once("error", (error) => {
        if (!settled) {
          this.child = null;
          finish({
            ok: false,
            error: new Error(`Falha ao iniciar o servidor embutido: ${error.message}`, {
              cause: error,
            }),
          });
        }
      });

      child.once("exit", (code, signal) => {
        if (this.stopping) {
          process.stdout.write(
            JSON.stringify({ type: "native-server.exited", pid: child.pid, code, signal }) + "\n",
          );
        }
        const wasReady = this.readyInfo !== null;
        this.child = null;
        this.readyInfo = null;
        if (!settled) {
          const detail = stderrTail.trim();
          finish({
            ok: false,
            error: new Error(
              detail
                ? `Servidor embutido encerrou antes de ficar pronto (código ${String(code ?? signal)}): ${detail}`
                : `Servidor embutido encerrou antes de ficar pronto (código ${String(code ?? signal)}).`,
            ),
          });
          return;
        }
        if (wasReady && !this.stopping) {
          this.startPromise = null;
          this.options.onUnexpectedExit?.({ code, signal });
        }
      });
    });

    return this.startPromise;
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.child = null;
      this.readyInfo = null;
      this.startPromise = null;
      return Promise.resolve();
    }

    const shutdownTimeoutMs = this.options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;

    this.stopping = new Promise<void>((resolveStop) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTimeout(forceKillTimer);
        this.child = null;
        this.readyInfo = null;
        this.startPromise = null;
        this.stopping = null;
        resolveStop();
      };

      child.once("close", done);
      child.once("error", done);

      const forceKillTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            done();
          }
        }
      }, shutdownTimeoutMs);

      try {
        child.stdin?.end();
      } catch {
        child.stdin?.destroy();
      }

      if (process.platform !== "win32" && child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGTERM");
        } catch {
          done();
        }
      }
    });

    return this.stopping;
  }
}
