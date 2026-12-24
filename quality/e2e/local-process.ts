import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";

export function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to reserve a loopback port")));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

export class FixtureBindConflict extends Error {}

export function nativeStartupError(output: string, port: number) {
  const message = "Native server exited before readiness: " + output.slice(-1500);
  return port > 0 && output.includes(`Failed to start server. Is port ${port} in use?`)
    ? new FixtureBindConflict(message)
    : new Error(message);
}

export async function retryFixtureBind<T>(start: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await start();
    } catch (error) {
      if (!(error instanceof FixtureBindConflict) || attempt >= 2) throw error;
    }
  }
}

type CommandOptions = {
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  onOutput?: (chunk: string) => void;
  signal?: AbortSignal;
};

export function runCommand(
  command: string,
  args: string[],
  { env = process.env, timeout = 300000, onOutput, signal }: CommandOptions = {},
) {
  return new Promise<{ code: number | null; output: string; timedOut: boolean }>(
    (resolve, reject) => {
      const child = spawn(command, args, {
        env,
        detached: process.platform !== "win32",
        shell: process.platform === "win32" && command.endsWith(".cmd"),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      let timedOut = false;
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      const signalGroup = (pid: number, terminationSignal: NodeJS.Signals) => {
        try {
          process.kill(-pid, terminationSignal);
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
          const detail = error instanceof Error ? error.message : "Unknown process error";
          const message = `Failed to send ${terminationSignal} to process group ${pid}: ${detail}\n`;
          output += message;
          onOutput?.(message);
        }
      };
      const stop = () => {
        const pid = child.pid;
        if (!pid || child.exitCode !== null) return;
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
            timeout: 10000,
            stdio: "ignore",
          });
        } else {
          signalGroup(pid, "SIGTERM");
          forceTimer = setTimeout(() => {
            signalGroup(pid, "SIGKILL");
          }, 5000);
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeout);
      signal?.addEventListener("abort", stop, { once: true });
      const capture = (chunk: Buffer) => {
        output += String(chunk);
        onOutput?.(String(chunk));
      };
      child.stdout.on("data", capture);
      child.stderr.on("data", capture);
      child.once("error", (error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        clearTimeout(forceTimer);
        signal?.removeEventListener("abort", stop);
        resolve({ code, output, timedOut });
      });
      if (signal?.aborted) stop();
    },
  );
}

export async function portClosed(port: number) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
    return false;
  } catch {
    return true;
  }
}
