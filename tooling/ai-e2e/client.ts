import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ClinicianAiSettings } from "@pluma/contracts/ai/provider-config";
import { PublicClinicianAiSettings } from "@pluma/contracts/ai/provider-config";
import { NativeServerReadySchema } from "@pluma/contracts/native-auth";
import { VaultStatusSchema } from "@pluma/contracts/vault";
import { Result, Schema } from "effect";

export interface HttpResponse<T = unknown> {
  readonly status: number;
  readonly ok: boolean;
  readonly body: T;
  readonly rawText: string;
}

export const SyntheticCredentialsSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  email: Schema.String,
  password: Schema.String,
  vaultRecoveryPassphrase: Schema.optional(Schema.String),
});
export type SyntheticCredentials = typeof SyntheticCredentialsSchema.Type;

export interface ManagedServerHandle {
  readonly origin: string;
  readonly directory: string;
  readonly pid: number;
  readonly shutdown: () => Promise<void>;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function assertLoopbackOrigin(rawOrigin: string): URL {
  const url = new URL(rawOrigin);
  assert(
    (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(url.hostname),
    `A ferramenta DX aceita apenas origens loopback (recebido: ${rawOrigin}).`,
  );
  assert(
    url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash,
    `Origem inválida: informe apenas protocolo, host e porta (${rawOrigin}).`,
  );
  return url;
}

function assertSyntheticEmail(email: string): void {
  assert(
    email.trim().toLowerCase().endsWith(".invalid"),
    `Por segurança clínica, credenciais de teste devem usar domínio sintético .invalid (recebido: ${email}).`,
  );
}

export class PlumaApiClient {
  readonly origin: string;
  private cookie = "";

  constructor(rawOrigin: string) {
    this.origin = assertLoopbackOrigin(rawOrigin).origin;
  }

  get sessionCookie(): string {
    return this.cookie;
  }

  private localUrl(input: RequestInfo | URL): URL {
    const url = new URL(input instanceof Request ? input.url : input, this.origin);
    assert(url.origin === this.origin, "O destino deve pertencer ao servidor de teste.");
    return url;
  }

  readonly fetchWithAuth: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      this.localUrl(input);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set("Origin", this.origin);
      if (this.cookie) headers.set("Cookie", this.cookie);
      return fetch(input, { ...init, headers, redirect: "error" });
    },
    { preconnect: fetch.preconnect },
  );

  async requestRaw(
    path: string,
    options: {
      readonly method?: string;
      readonly body?: unknown;
      readonly timeoutMs?: number;
      readonly extraHeaders?: Readonly<Record<string, string>>;
    } = {},
  ): Promise<HttpResponse> {
    const method = options.method ?? "GET";
    const headers: Record<string, string> = {
      Origin: this.origin,
      ...options.extraHeaders,
    };
    if (this.cookie) headers.Cookie = this.cookie;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const timeoutMs = options.timeoutMs ?? 120_000;
    const response = await fetch(this.localUrl(path), {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      timeout: timeoutMs,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    }).catch((error: unknown) => {
      throw new Error(
        `${method} ${path}: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    });
    const rawText = await response.text();
    let parsed: unknown = null;
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }
    if (path === "/api/auth/sign-in/password" && response.ok) {
      const setCookie = response.headers
        .getSetCookie()
        .map((entry) => entry.split(";")[0])
        .filter((entry): entry is string => Boolean(entry))
        .join("; ");
      if (setCookie) this.cookie = setCookie;
    }
    return { status: response.status, ok: response.ok, body: parsed, rawText };
  }

  async call(path: string, method = "GET", body?: unknown, timeoutMs = 120_000): Promise<unknown> {
    const result = await this.requestRaw(path, { method, body, timeoutMs });
    if (!result.ok) {
      throw new Error(
        `${method} ${path} retornou HTTP ${result.status}: ${result.rawText.slice(0, 400)}`,
      );
    }
    return result.body;
  }

  async decodeCall<A, I>(
    path: string,
    schema: Schema.Codec<A, I>,
    method = "GET",
    body?: unknown,
    timeoutMs = 120_000,
  ): Promise<A> {
    const value = await this.call(path, method, body, timeoutMs);
    return Schema.decodeUnknownSync(schema)(value);
  }

  async signIn(credentials: SyntheticCredentials): Promise<void> {
    assertSyntheticEmail(credentials.email);
    await this.call("/api/auth/sign-in/password", "POST", {
      email: credentials.email,
      password: credentials.password,
    });
    assert(this.cookie.length > 0, "Cookie de sessão não recebido após login sintético.");
  }

  async bootstrapDisposableVault(options: {
    readonly aiSettings: ClinicianAiSettings;
    readonly saveCredentialsPath?: string;
  }): Promise<{
    readonly credentials: SyntheticCredentials;
    readonly aiSettings: typeof PublicClinicianAiSettings.Type;
  }> {
    const status = await this.decodeCall("/api/vault/status", VaultStatusSchema);
    assert.equal(
      status.state,
      "uninitialized",
      `O cofre alvo já está inicializado (estado: ${status.state}).`,
    );
    const credentials: SyntheticCredentials = {
      name: "Verificador Sintético AI E2E",
      email: `ai-e2e-${crypto.randomUUID().slice(0, 12)}@example.invalid`,
      password: `syn-pass-${crypto.randomUUID()}`,
      vaultRecoveryPassphrase: `syn-vault-${crypto.randomUUID()}`,
    };
    if (options.saveCredentialsPath) {
      writeFileSync(options.saveCredentialsPath, `${JSON.stringify(credentials, null, 2)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
    }
    await this.call("/api/vault/create", "POST", {
      passphrase: credentials.vaultRecoveryPassphrase,
    });
    await this.call("/api/setup/admin", "POST", {
      name: credentials.name,
      email: credentials.email,
      password: credentials.password,
    });
    await this.signIn(credentials);
    const saved = await this.decodeCall(
      "/api/settings/ai",
      PublicClinicianAiSettings,
      "PUT",
      options.aiSettings,
    );
    return { credentials, aiSettings: saved };
  }
}

export async function spawnDisposableServer(options: {
  readonly nemotronDirectory?: string;
  readonly localAiDirectory?: string;
}): Promise<ManagedServerHandle> {
  const directory = mkdtempSync(join(tmpdir(), "pluma-ai-e2e-vault-"));
  const vaultPath = join(directory, "clinic.plumavault");
  const serverEntry = resolve(import.meta.dir, "../../apps/server/src/server.ts");
  const args = [
    serverEntry,
    "--host",
    "127.0.0.1",
    "--port",
    "0",
    "--no-open",
    "--vault",
    vaultPath,
    ...(options.nemotronDirectory ? ["--nemotron-directory", options.nemotronDirectory] : []),
    ...(options.localAiDirectory ? ["--local-ai-directory", options.localAiDirectory] : []),
  ];
  const child = Bun.spawn(["bun", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      PLUMA_DISABLE_OS_KEYRING: "1",
    },
  });

  const ready = Promise.withResolvers<string>();
  let stderrTail = "";
  void (async () => {
    let remaining = "";
    for await (const chunk of child.stderr.pipeThrough(new TextDecoderStream())) {
      stderrTail = (stderrTail + chunk).slice(-4096);
      const lines = (remaining + chunk).split("\n");
      remaining = lines.pop()?.slice(-4096) ?? "";
      for (const line of lines) {
        if (
          /^\{"type":"nemotron\.refinement_error","stage":"[a-z_]{1,32}"(?:,"error":"[A-Za-z0-9_]{1,64}")?\}\r?$/u.test(
            line,
          )
        ) {
          console.error(line);
        }
      }
    }
  })().catch(() => undefined);

  void (async () => {
    let buffer = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const decoded = Schema.decodeUnknownResult(NativeServerReadySchema)(JSON.parse(line));
          if (Result.isSuccess(decoded)) {
            ready.resolve(decoded.success.origin);
          }
        } catch {
          continue;
        }
      }
    }
    ready.reject(
      new Error(`Servidor descartável encerrou antes de ficar pronto: ${stderrTail || "sem logs"}`),
    );
  })().catch((error: unknown) => ready.reject(error));

  const shutdown = async () => {
    if (child.exitCode === null) {
      if (process.platform === "win32") {
        Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(child.pid)], {
          stdout: "ignore",
          stderr: "ignore",
        });
      } else {
        child.kill("SIGTERM");
      }
      const exited = await Promise.race([
        child.exited.then(() => true),
        Bun.sleep(5_000).then(() => false),
      ]);
      if (!exited && child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  };

  try {
    const origin = await Promise.race([
      ready.promise,
      Bun.sleep(60_000).then(() => {
        throw new Error(`Tempo esgotado aguardando servidor descartável: ${stderrTail}`);
      }),
    ]);
    return { origin, directory, pid: child.pid, shutdown };
  } catch (error) {
    await shutdown();
    throw error;
  }
}

export async function runSequential<T, R>(
  items: readonly T[],
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  async function step(index: number): Promise<R[]> {
    const current = items[index];
    if (current === undefined) return results;
    results.push(await work(current, index));
    return step(index + 1);
  }
  return step(0);
}
