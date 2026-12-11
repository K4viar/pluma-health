import { randomUUID, randomBytes, createHash } from "node:crypto";
import { Schema } from "effect";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const suffix = randomBytes(5).toString("hex");
const ids = ["smoke-a-" + suffix, "smoke-b-" + suffix];
const ports = [
  Number(process.env.PLUMA_SMOKE_PORT_A ?? 18791),
  Number(process.env.PLUMA_SMOKE_PORT_B ?? 18792),
];
const owned = new Set<string>();
const ownedSecrets = new Set<string>();
const scratch = mkdtempSync(join(tmpdir(), "pluma-managed-smoke-"));
const origins = ports.map((port) => "http://127.0.0.1:" + port);
const pass = randomBytes(32).toString("base64url");
const adminPassword = randomBytes(32).toString("base64url");
function command(args: string[], allowFailure = false) {
  const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  if (result.exitCode !== 0 && !allowFailure)
    throw new Error("Command failed: " + args.slice(0, 3).join(" "));
  return result.exitCode;
}
function workspace(action: string, id: string, port: number, managed = false) {
  command([
    process.execPath,
    "tooling/cloud-workspace.ts",
    action,
    id,
    "--port",
    String(port),
    ...(managed ? ["--managed-unlock"] : []),
  ]);
}
function withInput(args: string[], input: unknown) {
  const result = Bun.spawnSync(args, {
    stdin: Buffer.from(JSON.stringify(input)),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error("Synthetic provisioning or restore failed: " + args.slice(0, 3).join(" "));
  return result.stdout.toString();
}
function provision(id: string) {
  const secret = "pluma-staging-" + id + "-unlock";
  if (command(["podman", "secret", "inspect", secret], true) === 0)
    throw new Error("Smoke secret collision");
  withInput(["podman", "secret", "create", secret, "-"], { passphrase: pass });
  ownedSecrets.add(secret);
  const receipt = withInput([process.execPath, "tooling/cloud-workspace.ts", "provision", id], {
    name: "Synthetic Alpha",
    email: "synthetic-alpha@example.invalid",
    password: adminPassword,
  });
  const parsed = Schema.decodeUnknownSync(
    Schema.Struct({
      userId: Schema.String,
      recoveryKey: Schema.String,
      backupConfigured: Schema.Boolean,
    }),
  )(JSON.parse(receipt.trim().split("\n").at(-1)!));
  assert(parsed.backupConfigured);
  assert(parsed.recoveryKey.length > 16);
}
async function signIn(origin: string) {
  const login = await request(origin, "/api/auth/sign-in/password", "", {
    email: "synthetic-alpha@example.invalid",
    password: adminPassword,
  });
  assert.equal(login.status, 200);
  return login.headers
    .getSetCookie()
    .map((x) => x.split(";")[0])
    .join("; ");
}

async function ready(origin: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      // eslint-disable-next-line no-await-in-loop -- Poll only our own ephemeral origin until ready.
      if ((await fetch(origin + "/healthz", { signal: AbortSignal.timeout(1000) })).ok) return;
    } catch {
      /* Starting. */
    }
    // eslint-disable-next-line no-await-in-loop -- Wait before repeating the bounded readiness probe.
    await Bun.sleep(250);
  }
  throw new Error("Workspace did not become ready");
}
function request(origin: string, path: string, cookie = "", body?: unknown) {
  return fetch(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Origin: origin,
      Cookie: cookie,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
}
async function initialize(origin: string, name: string) {
  await ready(origin);
  const response = await request(origin, "/api/vault/create", "", {
    masterPassword: pass,
    enableOsUnlock: false,
    profile: {
      name,
      email: name.toLowerCase().replaceAll(" ", "-") + "@example.invalid",
      password: adminPassword,
    },
  });
  assert.equal(response.status, 201);
  const cookie = response.headers
    .getSetCookie()
    .map((x) => x.split(";")[0])
    .join("; ");
  assert(cookie.includes("pluma-health.session="));
  return cookie;
}
async function job(origin: string, cookie: string, id: string) {
  const decode = Schema.decodeUnknownSync(
    Schema.Struct({
      job: Schema.Struct({
        status: Schema.String,
        result: Schema.optional(
          Schema.NullOr(
            Schema.Struct({ type: Schema.String, artifactId: Schema.optional(Schema.String) }),
          ),
        ),
      }),
    }),
  );
  for (let i = 0; i < 80; i++) {
    // eslint-disable-next-line no-await-in-loop -- Poll only the requested backup job.
    const response = await request(origin, "/api/jobs/" + id, cookie);
    assert.equal(response.status, 200);
    // eslint-disable-next-line no-await-in-loop -- Decode each poll before deciding to continue.
    const value = decode(await response.json()).job;
    if (value.status === "succeeded") return value;
    if (["failed", "cancelled"].includes(value.status)) throw new Error("Snapshot failed");
    // eslint-disable-next-line no-await-in-loop -- Give the existing job scheduler time to work.
    await Bun.sleep(250);
  }
  throw new Error("Snapshot timed out");
}
try {
  const a = ids[0]!,
    oa = origins[0]!,
    ob = origins[1]!;
  for (const [i, id] of ids.entries()) {
    if (
      command(["podman", "volume", "exists", "pluma-staging-" + id + "-vault"], true) === 0 ||
      command(["podman", "container", "exists", "pluma-staging-" + id], true) === 0 ||
      command(["podman", "volume", "exists", "pluma-staging-" + id + "-backups"], true) === 0
    )
      throw new Error("Smoke workspace collision");
    owned.add(id);
    if (i === 0) provision(id);
    workspace("start", id, ports[i]!, i === 0);
  }
  const [ca, cb] = await Promise.all([
    ready(oa).then(() => signIn(oa)),
    initialize(ob, "Synthetic Beta"),
  ]);
  const [ea, eb] = await Promise.all([
    request(oa, "/api/environment"),
    request(ob, "/api/environment"),
  ]);
  const decodeEnv = Schema.decodeUnknownSync(
    Schema.Struct({
      environment: Schema.Struct({
        environmentId: Schema.String,
        deploymentMode: Schema.Literal("hosted-staging"),
      }),
    }),
  );
  assert.notEqual(
    decodeEnv(await ea.json()).environment.environmentId,
    decodeEnv(await eb.json()).environment.environmentId,
  );
  const status = Schema.decodeUnknownSync(
    Schema.Struct({ state: Schema.String, managed: Schema.Boolean }),
  )(await (await request(oa, "/api/vault/status")).json());
  assert.equal(status.state, "unlocked");
  assert(status.managed);
  assert.equal((await request(oa, "/api/vault/lock", ca, {})).status, 403);
  assert.equal((await request(oa, "/api/vault/unlock", "", { password: pass })).status, 403);
  assert.equal((await request(oa, "/api/vault/restore/preflight", ca, {})).status, 403);
  assert.equal((await request(oa, "/api/patients", cb)).status, 401);
  assert.equal((await request(ob, "/api/patients", ca)).status, 401);
  const sentinel = "SYNTHETIC_CLOUD_" + suffix;
  const patient = await request(oa, "/api/patients", ca, {
    requestId: randomUUID(),
    demographics: {
      fullName: sentinel,
      documentId: "52998224725",
      dateOfBirth: "1990-01-01",
      sexGender: "female",
      phone: "11999999999",
      email: "",
      address: "",
      notes: "SYNTHETIC_NATIVE_NOTE_b19f",
    },
  });
  assert.equal(patient.status, 201);
  const own = await request(oa, "/api/patients", ca);
  const other = await request(ob, "/api/patients", cb);
  assert.equal(own.status, 200);
  assert.equal(other.status, 200);
  assert((await own.text()).includes(sentinel));
  assert(!(await other.text()).includes(sentinel));
  const backup = await request(oa, "/api/vault/snapshots", ca, { requestId: randomUUID() });
  assert.equal(backup.status, 202);
  const { jobId } = Schema.decodeUnknownSync(Schema.Struct({ jobId: Schema.String }))(
    await backup.json(),
  );
  const completed = await job(oa, ca, jobId);
  assert(completed.result?.artifactId);
  const download = await request(
    oa,
    "/api/vault/snapshots/" + completed.result.artifactId + "/file",
    ca,
  );
  assert.equal(download.status, 200);
  const bytes = new Uint8Array(await download.arrayBuffer());
  assert(bytes.length > 0);
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    download.headers.get("X-Content-SHA256"),
  );
  assert(!Buffer.from(bytes).includes(Buffer.from(sentinel)));
  assert.equal(
    (await request(ob, "/api/vault/snapshots/" + completed.result.artifactId + "/file", cb)).status,
    404,
  );
  workspace("stop", a, ports[0]!);
  workspace("start", a, ports[0]!, true);
  await ready(oa);
  assert.equal(
    Schema.decodeUnknownSync(Schema.Struct({ state: Schema.String }))(
      await (await request(oa, "/api/vault/status")).json(),
    ).state,
    "unlocked",
  );
  const login = await request(oa, "/api/auth/sign-in/password", "", {
    email: "synthetic-alpha@example.invalid",
    password: adminPassword,
  });
  assert.equal(login.status, 200);
  const cookie = login.headers
    .getSetCookie()
    .map((x) => x.split(";")[0])
    .join("; ");
  assert((await (await request(oa, "/api/patients", cookie)).text()).includes(sentinel));
  // Independent restore using the exact packaged executable, outside either live vault.
  const artifact = join(scratch, "download.plumavault");
  const restored = join(scratch, "restored.plumavault");
  writeFileSync(artifact, bytes, { mode: 0o600 });
  const binary = resolve("output/cloud-release/pluma-health");
  const restoredReceipt = withInput(
    [binary, "--restore-source", artifact, "--restore-as-new", "--vault", restored],
    { passphrase: pass },
  );
  const result = Schema.decodeUnknownSync(
    Schema.Struct({ ok: Schema.Literal(true), sourceSha256: Schema.String }),
  )(JSON.parse(restoredReceipt.trim().split("\n").at(-1)!));
  assert.equal(result.sourceSha256, createHash("sha256").update(bytes).digest("hex"));
  console.log(
    "Hosted container smoke passed: independent managed provisioning, unattended unlock, cross-workspace isolation, separate backup volume, verified portable restore and persistent records after restart.",
  );
} finally {
  for (const id of owned) {
    command(["podman", "stop", "--time", "60", "pluma-staging-" + id], true);
    command(["podman", "rm", "pluma-staging-" + id], true);
    command(["podman", "volume", "rm", "pluma-staging-" + id + "-vault"], true);
    command(["podman", "volume", "rm", "pluma-staging-" + id + "-backups"], true);
  }
  for (const secret of ownedSecrets) command(["podman", "secret", "rm", secret], true);
  rmSync(scratch, { recursive: true, force: true });
}
