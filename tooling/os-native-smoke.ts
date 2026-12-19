import { UuidString } from "@pluma/contracts/schema";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { zstdDecompressSync } from "node:zlib";
import { Schema } from "effect";
import { sessionStatusSchema } from "@pluma/contracts/auth";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import {
  VaultCreateOutputSchema,
  VaultRecoveryKeyOutputSchema,
  VaultStatusSchema,
} from "@pluma/contracts/vault";
import { NativeJobSummarySchema, type NativeJobResult } from "@pluma/contracts/vault-jobs";

const executable = resolve(
  import.meta.dir,
  "../output/release",
  process.platform === "win32" ? "pluma-health.exe" : "pluma-health",
);
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(PLUMA_|PLUMA_)/iu.test(name)),
);
const readyMessage = Schema.fromJsonString(
  Schema.Struct({ type: Schema.Literal("native-server.ready"), origin: Schema.String }),
);
const jobOutput = Schema.Struct({ job: NativeJobSummarySchema });
const jobAccepted = Schema.Struct({ jobId: UuidString });
const ciphertext = Schema.Struct({
  envelope: Schema.Struct({ ciphertext: Schema.NonEmptyString }),
});
const keyringEnvelope = ciphertext.pipe(
  Schema.fieldsAssign(
    Schema.Struct({
      service: Schema.Literal("pluma-health.vault"),
      account: Schema.NonEmptyString,
      keyId: UuidString,
    }).fields,
  ),
);
const vaultEnvelopes = Schema.Struct({
  masterPassword: ciphertext,
  recoveryKey: ciphertext,
  osKeyring: Schema.NullOr(keyringEnvelope),
});
const metaDocument = Schema.fromJsonString(
  Schema.Struct({
    vaultId: UuidString,
    envelopes: Schema.Record(Schema.String, Schema.Unknown),
  }),
);
const masterPassword = "Smoke-only original master password";
const newMasterPassword = "Smoke-only rotated master password";
const recoveryPassword = "Smoke-only master password after recovery";
const profile = {
  name: "Perfil sintético NATIVE_SMOKE_ADMIN",
  email: "native-smoke-admin@example.invalid",
  password: "Smoke-only profile password",
};
const demographics = {
  fullName: "Paciente sintético NATIVE_SMOKE_PATIENT",
  documentId: "93541134780",
  dateOfBirth: "1990-01-01",
  sexGender: "not_disclosed",
};
const pin = "2648";

async function deadline<T>(work: Promise<T>, description: string, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(description + " timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function withServer<T>(
  vault: string,
  verify: (client: ReturnType<typeof api>) => Promise<T>,
): Promise<T> {
  const args = [executable, "--vault", vault, "--host", "127.0.0.1", "--port", "0"];
  const child = Bun.spawn([...args, "--no-open", "--shutdown-on-stdin-close"], {
    cwd: dirname(vault),
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    timeout: 120_000,
    killSignal: "SIGKILL",
  });
  const ready = Promise.withResolvers<string>();
  const lines = createInterface({ input: Readable.from(child.stdout) });
  lines.once("line", (line) => {
    try {
      const { origin } = Schema.decodeUnknownSync(readyMessage)(line);
      assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/u);
      ready.resolve(origin);
    } catch (error) {
      ready.reject(error);
    }
  });
  lines.once("close", () => ready.reject(new Error("Standalone server exited before readiness")));
  lines.once("error", ready.reject);
  try {
    return await verify(api(await deadline(ready.promise, "Standalone startup", 20_000)));
  } finally {
    try {
      const [code] = await deadline(
        Promise.all([child.exited, child.exitCode === null ? child.stdin.end() : undefined]),
        "Graceful standalone shutdown",
        12_000,
      );
      assert.equal(code, 0, "Standalone server exit code");
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
      lines.close();
    }
  }
}

function api(origin: string) {
  let cookie = "";
  async function request(
    path: string,
    expected: number,
    body?: unknown,
    method: "GET" | "POST" | "PATCH" = body === undefined ? "GET" : "POST",
  ) {
    const response = await fetch(origin + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        Connection: "close",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status !== expected) {
      await response.body?.cancel();
      throw new Error(`${path} returned HTTP ${response.status}, expected ${expected}`);
    }
    return response;
  }
  const client = {
    request,
    async read<A, I>(schema: Schema.Codec<A, I>, path: string, expected: number, body?: unknown) {
      const response = await request(path, expected, body);
      return Schema.decodeUnknownSync(schema)(await response.json());
    },
    async check(path: string, expected: number, body?: unknown) {
      const response = await request(path, expected, body);
      await response.arrayBuffer();
      return response.headers;
    },
    setCookie(value: string) {
      cookie = value;
    },
    async signIn(method: "pin" | "password", body: unknown) {
      cookie = sessionCookie(await client.check("/api/auth/sign-in/" + method, 200, body));
    },
  };
  return client;
}

function sessionCookie(headers: Headers): string {
  const value = headers.getSetCookie().find((cookie) => cookie.startsWith("pluma-health.session="));
  assert(value, "Missing session cookie");
  const [cookie] = value.split(";");
  assert(cookie);
  return cookie;
}

async function status(client: ReturnType<typeof api>) {
  return client.read(VaultStatusSchema, "/api/vault/status", 200);
}

function readMeta(directory: string) {
  return Schema.decodeUnknownSync(metaDocument)(
    readFileSync(join(directory, "vault.meta.json"), "utf8"),
  );
}

function checkMeta(directory: string, usesKeyring: boolean) {
  const { envelopes } = readMeta(directory);
  assert.deepEqual(Object.keys(envelopes).toSorted(), [
    "masterPassword",
    "osKeyring",
    "recoveryKey",
  ]);
  const decoded = Schema.decodeUnknownSync(vaultEnvelopes)(envelopes);
  assert.equal(decoded.osKeyring !== null, usesKeyring);
  const leftovers = readdirSync(directory).filter((name) =>
    /(?:^|\.)(?:tmp|bak)(?:\.|$)/iu.test(name),
  );
  assert.deepEqual(leftovers, [], `Staging files left in ${directory}`);
  return decoded;
}

async function createSnapshot(client: ReturnType<typeof api>, kind?: "clinical") {
  const accepted = await client.read(jobAccepted, "/api/vault/snapshots", 202, {
    kind,
    requestId: crypto.randomUUID(),
  });
  const expires = Date.now() + 20_000;
  const published = async (): Promise<Extract<NativeJobResult, { type: "snapshot" }>> => {
    assert(Date.now() < expires, "Snapshot job timed out");
    const { job } = await client.read(jobOutput, "/api/jobs/" + accepted.jobId, 200);
    if (job.status === "succeeded") {
      assert(job.result?.type === "snapshot", "Snapshot result missing");
      return job.result;
    }
    assert(job.status === "queued" || job.status === "running", `Snapshot job ${job.status}`);
    await Bun.sleep(150);
    return published();
  };
  return published();
}

async function exportSnapshot(client: ReturnType<typeof api>, path: string) {
  const { artifactId } = await createSnapshot(client);
  const response = await client.request("/api/vault/snapshots/" + artifactId + "/file", 200);
  await Bun.write(path, response);
}

async function restoreSnapshot(source: string, vault: string) {
  const child = Bun.spawn(
    [executable, "--restore-source", source, "--restore-as-new", "--vault", vault],
    {
      cwd: dirname(vault),
      env,
      stdin: new Blob([JSON.stringify({ passphrase: newMasterPassword })]),
      stdout: "pipe",
      stderr: "inherit",
      timeout: 25_000,
      killSignal: "SIGKILL",
    },
  );
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  assert.equal(code, 0, "Standalone restore exit code");
  const result = Schema.fromJsonString(
    Schema.Struct({ ok: Schema.Literal(true), recoveryKeyPreserved: Schema.Literal(true) }),
  );
  Schema.decodeUnknownSync(result)(output);
}

function assertEncryptedSqlite(database: Buffer, wal?: Buffer) {
  assert(
    database.subarray(0, 16).equals(Buffer.from("SQLite format 3\0")),
    "Invalid SQLite header",
  );
  const files = wal ? [database, wal] : [database];
  for (const bytes of files) {
    for (const value of [
      profile.name,
      profile.email,
      profile.password,
      demographics.fullName,
      demographics.documentId,
    ]) {
      assert(
        !bytes.includes(Buffer.from(value)) && !bytes.includes(Buffer.from(value, "utf16le")),
        "SQLite contains plaintext from the synthetic record or profile",
      );
    }
  }
}

function assertEncryptedVault(vault: string) {
  const wal = vault + "-wal";
  assertEncryptedSqlite(readFileSync(vault), existsSync(wal) ? readFileSync(wal) : undefined);
}

async function smoke(root: string) {
  const sourceDirectory = join(root, "source");
  const restoreDirectory = join(root, "restored");
  mkdirSync(sourceDirectory);
  mkdirSync(restoreDirectory);
  const source = join(sourceDirectory, "clinic.plumavault");
  const restored = join(restoreDirectory, "clinic.plumavault");
  const backup = join(root, "backup.plumavault");

  const { usesKeyring, originalRecoveryKey, userId, cookie } = await withServer(
    source,
    async (client) => {
      const initial = await status(client);
      assert(initial.state === "uninitialized", "Expected a new vault");
      const keyringAvailable = initial.methods.osKeyringAvailable;
      if (!keyringAvailable) {
        assert.equal(process.platform, "linux", "Native keyring is required on Windows and macOS");
        assert(initial.methods.osKeyringUnavailableReason);
      }
      const response = await client.request("/api/vault/create", 201, {
        masterPassword,
        profile,
        enableOsUnlock: keyringAvailable,
      });
      const created = Schema.decodeUnknownSync(VaultCreateOutputSchema)(await response.json());
      assert(created.status.state === "unlocked" && created.user?.role === "admin");
      assert.equal(created.status.methods.osKeyring, keyringAvailable);
      checkMeta(sourceDirectory, keyringAvailable);
      return {
        usesKeyring: keyringAvailable,
        originalRecoveryKey: created.recoveryKey,
        userId: created.user.id,
        cookie: sessionCookie(response.headers),
      };
    },
  );

  await withServer(source, async (client) => {
    const reopened = await status(client);
    if (usesKeyring) {
      assert(
        reopened.state === "unlocked" && reopened.methods.osKeyring,
        "Native auto-unlock failed",
      );
    } else {
      assert(reopened.state === "locked" && reopened.initialized && !reopened.metaMissing);
      assert(!reopened.methods.osKeyring && !reopened.methods.osKeyringAvailable);
      const failure = Schema.Struct({ code: Schema.Literal("os-keyring-unavailable") });
      await client.read(failure, "/api/vault/unlock/os", 400, {});
      assert.equal((await status(client)).state, "locked");
      await client.check("/api/vault/unlock", 200, { password: masterPassword });
    }
    client.setCookie(cookie);
    assert.equal((await client.read(sessionStatusSchema, "/api/session", 200)).user?.id, userId);
    await client.check("/api/auth/pin", 200, { currentPassword: profile.password, pin });
    const cleared = await client.check("/api/auth/lock-session", 200, {});
    assert(
      cleared
        .getSetCookie()
        .some((value) => value.startsWith("pluma-health.session=") && value.includes("Max-Age=0")),
    );
    assert.equal(
      (await client.read(sessionStatusSchema, "/api/session", 200)).authenticated,
      false,
    );
    await client.signIn("pin", { userId, pin });
    assert.equal((await client.read(sessionStatusSchema, "/api/session", 200)).user?.id, userId);
    await client.check("/api/vault/lock", 200, {});
    const locked = await status(client);
    assert(locked.state === "locked" && locked.manuallyLocked);
    await client.check("/api/session", 423);
  });
  console.log(
    usesKeyring
      ? "PASS native keyring auto-unlock"
      : "PASS unavailable keyring leaves the vault locked",
  );

  const { patientId, recoveryKey: rotatedRecoveryKey } = await withServer(
    source,
    async (client) => {
      assert.equal(
        (await status(client)).state,
        usesKeyring ? "unlocked" : "locked",
        "Startup should apply the saved keyring preference after an in-process manual lock",
      );
      if (!usesKeyring) await client.check("/api/vault/unlock", 200, { password: masterPassword });
      await client.signIn("pin", { userId, pin });
      const { patient } = await client.read(NativePatientOutputSchema, "/api/patients", 201, {
        requestId: crypto.randomUUID(),
        demographics,
      });
      const initial = checkMeta(sourceDirectory, usesKeyring);
      await client.check("/api/vault/recovery", 200, {
        currentPassword: masterPassword,
        newPassword: newMasterPassword,
      });
      const rotated = checkMeta(sourceDirectory, usesKeyring);
      assert.notEqual(
        rotated.masterPassword.envelope.ciphertext,
        initial.masterPassword.envelope.ciphertext,
      );
      const { recoveryKey } = await client.read(
        VaultRecoveryKeyOutputSchema,
        "/api/vault/recovery-key/regenerate",
        200,
        {
          currentPassword: newMasterPassword,
        },
      );
      assert.notEqual(recoveryKey, originalRecoveryKey);
      const regenerated = checkMeta(sourceDirectory, usesKeyring);
      assert.notEqual(
        regenerated.recoveryKey.envelope.ciphertext,
        rotated.recoveryKey.envelope.ciphertext,
      );
      await client.check("/", 200);
      await client.check("/api/medcalc/health", 200);
      await exportSnapshot(client, backup);
      // The archive runs in a separate worker that must be loadable from the executable.
      const directory = join(root, "clinical");
      const policy = await client.request(
        "/api/vault/backup-policy",
        200,
        {
          enabled: false,
          intervalMinutes: 60,
          directory,
          clinicalArchive: { transcripts: false, drafts: false, scheduling: false },
        },
        "PATCH",
      );
      await policy.body?.cancel();
      const archive = await createSnapshot(client, "clinical");
      assert(archive.clinicalArchive && existsSync(join(directory, archive.fileName)));
      assertEncryptedVault(source);
      return { patientId: patient.id, recoveryKey };
    },
  );
  console.log("PASS session revocation, PIN sign-in, manual lock and atomic metadata writes");

  await restoreSnapshot(backup, restored);
  checkMeta(restoreDirectory, false);
  await withServer(restored, async (client) => {
    assert.equal((await status(client)).state, "locked");
    await client.check("/api/vault/unlock", 401, { password: masterPassword });
    await client.check("/api/vault/unlock/recovery", 401, {
      recoveryKey: originalRecoveryKey,
      newMasterPassword: recoveryPassword,
    });
    assert.equal((await status(client)).state, "locked");
    await client.check("/api/vault/unlock", 200, { password: newMasterPassword });
    const login = { email: profile.email, password: profile.password };
    await client.signIn("password", login);
    await client.check("/api/vault/lock", 200, {});
    await client.check("/api/vault/unlock/recovery", 200, {
      recoveryKey: rotatedRecoveryKey,
      newMasterPassword: recoveryPassword,
    });
    await client.signIn("password", login);
    const { patient } = await client.read(
      NativePatientOutputSchema,
      "/api/patients/" + patientId,
      200,
    );
    assert.equal(patient.fullName, demographics.fullName);
    assert.equal(patient.documentId, demographics.documentId);
    checkMeta(restoreDirectory, false);
    assertEncryptedVault(restored);
  });
  assertEncryptedSqlite(zstdDecompressSync(readFileSync(backup)));
  console.log("PASS restore with rotated credentials and encrypted SQLite records");
}

assert(await Bun.file(executable).exists(), `Run bun run build first. Missing ${executable}`);
const started = performance.now();
const directory = mkdtempSync(join(tmpdir(), "pluma-native-smoke-"));
try {
  await smoke(directory);
} finally {
  try {
    // CI deletes the isolated macOS Keychain because Bun cannot delete the compiled server's item.
    const ephemeralKeychain =
      process.platform === "darwin" && process.env["PLUMA_SMOKE_EPHEMERAL_KEYCHAIN"] === "1";
    const source = join(directory, "source");
    if (!ephemeralKeychain && (await Bun.file(join(source, "vault.meta.json")).exists())) {
      const { vaultId, envelopes } = readMeta(source);
      if (envelopes.osKeyring) {
        const entry = Schema.decodeUnknownSync(keyringEnvelope)(envelopes.osKeyring);
        assert.equal(entry.account, `vault:${vaultId}:${entry.keyId}`);
        const credential = { service: entry.service, name: entry.account };
        assert(await Bun.secrets.delete(credential), "Could not remove the smoke credential");
        if (process.platform === "win32") {
          assert((await Bun.secrets.get(credential)) === null, "Credential Manager entry remains");
        }
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
console.log(
  `PASS native smoke (${process.platform}, ${((performance.now() - started) / 1000).toFixed(1)} s)`,
);
