import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { Result, Schema } from "effect";
import { NativeServerReadySchema } from "@pluma/contracts/native-auth";
import type { ChaoticClinicManifest } from "./contract";

export async function startSeedServer(vaultPath: string) {
  const directory = dirname(vaultPath);
  const ready = Promise.withResolvers<string>();
  let diagnostics = "";
  const server = spawn(
    process.execPath,
    [
      "--no-env-file",
      resolve("apps/server/src/server.ts"),
      "--port",
      "0",
      "--host",
      "127.0.0.1",
      "--no-open",
      "--shutdown-on-stdin-close",
      "--vault",
      vaultPath,
      "--local-ai-directory",
      join(directory, "local-ai"),
      "--nemotron-directory",
      join(directory, "nemotron"),
      "--snapshot-directory",
      join(directory, "snapshots"),
    ],
    {
      env: { PATH: process.env.PATH, PLUMA_DISABLE_OS_KEYRING: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const exited = new Promise<number | null>((done, reject) => {
    server.once("error", reject);
    server.once("close", done);
  });
  const lines = createInterface({ input: server.stdout });
  lines.on("line", (line) => {
    if (!line.startsWith("{")) return;
    try {
      const message = Schema.decodeUnknownResult(NativeServerReadySchema)(JSON.parse(line));
      if (Result.isSuccess(message)) ready.resolve(message.success.origin);
    } catch (error) {
      ready.reject(error);
    }
  });
  server.stderr.on("data", (chunk: Buffer) => {
    diagnostics = (diagnostics + chunk.toString()).slice(-2000);
  });
  const close = async () => {
    server.stdin.end();
    const deadline = setTimeout(() => server.kill("SIGKILL"), 15000);
    try {
      const code = await exited;
      if (code !== 0) throw new Error("Native server shutdown failed: " + diagnostics);
    } finally {
      clearTimeout(deadline);
    }
  };
  const deadline = setTimeout(
    () => ready.reject(new Error("Native server readiness timed out")),
    20_000,
  );
  try {
    const origin = await Promise.race([
      ready.promise,
      exited.then(() => {
        throw new Error("Native server exited: " + diagnostics);
      }),
    ]);
    return { origin, close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

export function clinicRequest(origin: string, cookie = "") {
  return async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(origin + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        Connection: "close",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response;
  };
}

export function sessionCookie(response: Response) {
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  if (!cookie) throw new Error("Missing synthetic session cookie");
  return cookie;
}

export async function startClinicServer(vaultPath: string, manifest: ChaoticClinicManifest) {
  const server = await startSeedServer(vaultPath);
  try {
    const send = clinicRequest(server.origin);
    await send("/api/vault/unlock", "POST", { passphrase: manifest.recoveryPassphrase });
    const { email, password } = manifest.accounts.admin;
    const cookie = sessionCookie(
      await send("/api/auth/sign-in/password", "POST", { email, password }),
    );
    return { ...server, cookie };
  } catch (error) {
    await server.close();
    throw error;
  }
}
