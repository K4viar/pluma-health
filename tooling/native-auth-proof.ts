import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Effect, ManagedRuntime, Schema } from "effect";
import { signInWithPasswordInputSchema, signInWithPinInputSchema } from "@medsuite/contracts/auth";
import { NativeSessionStatusSchema } from "@medsuite/contracts/native-auth";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  createInitialLocalAdmin,
  createLocalUser,
  readVaultSession,
  signInWithPassword,
  signInWithPin,
  signOutSession,
} from "../packages/server-runtime/src/auth/index";
import { vaultMetaPath } from "../packages/server-runtime/src/vault/index";
import {
  VaultLifecycleService,
  makeVaultLifecycleLayer,
} from "../packages/server-runtime/src/services/vault-lifecycle";
import { openVault } from "../packages/vault-store/src/index";
import {
  nativeVaultReducer,
  readNativeSystemAudit,
  searchNativePatientsWithAudit,
} from "../packages/projections/src/system-audit";

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--inject-plaintext"))
    throw new Error("Unsupported proof argument");
  const directory = mkdtempSync(join(tmpdir(), "pluma-native-auth-proof-"));
  const path = join(directory, "clinic.pepvault");
  const passphrase = `SYNTHETIC_RECOVERY_${randomUUID()}`;
  const password = `SYNTHETIC_PASSWORD_${randomUUID()}`;
  const viewerPassword = `SYNTHETIC_VIEWER_PASSWORD_${randomUUID()}`;
  const name = `SYNTHETIC_AUTH_NAME_${randomUUID()}`;
  const viewerName = `SYNTHETIC_VIEWER_NAME_${randomUUID()}`;
  const email = `synthetic_${randomUUID()}@example.invalid`;
  const viewerEmail = `viewer_${randomUUID()}@example.invalid`;
  const adminPin = "2468";
  const viewerPin = "1357";
  const runtime = ManagedRuntime.make(makeVaultLifecycleLayer(path));
  let server: ReturnType<typeof Bun.serve> | undefined;
  let receipt;
  try {
    const service = await runtime.runPromise(VaultLifecycleService);
    const initial = await runtime.runPromise(service.status);
    assert.equal(initial.state, "uninitialized");
    assert.equal(initial.initialized, false);
    const created = await runtime.runPromise(
      service.create({ masterPassword: passphrase, enableOsUnlock: false }),
    );
    assert.ok(created.recoveryKey.length >= 40);
    assert.ok(existsSync(vaultMetaPath(path)));
    const vault = await runtime.runPromise(service.withVault((opened) => Effect.succeed(opened)));
    const admin = await createInitialLocalAdmin(vault, {
      name,
      email,
      password,
      pin: adminPin,
    });
    assert.equal(admin.role, "admin");
    assert.equal(admin.hasPin, true);
    const viewer = await createLocalUser(
      vault,
      { id: admin.id, name: admin.name, role: admin.role },
      {
        name: viewerName,
        email: viewerEmail,
        password: viewerPassword,
        role: "viewer",
        pin: viewerPin,
      },
    );
    assert.equal(viewer.role, "viewer");
    assert.equal(viewer.hasPin, true);

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        try {
          return await runtime.runPromise(
            service.withVault((opened) =>
              Effect.tryPromise(async () => {
                if (url.pathname === "/api/session" && request.method === "GET") {
                  const active = readVaultSession(opened, request.headers);
                  return Response.json(
                    active
                      ? { authenticated: true, user: active.user }
                      : { authenticated: false, user: null },
                  );
                }
                if (url.pathname === "/api/auth/sign-in/password" && request.method === "POST") {
                  const input = Schema.decodeUnknownSync(signInWithPasswordInputSchema)(
                    await request.json(),
                  );
                  try {
                    const signed = await signInWithPassword(opened, input);
                    return Response.json(
                      { ok: true, user: signed.user },
                      {
                        headers: {
                          "Set-Cookie": buildSessionCookie(signed.token, { secure: false }),
                        },
                      },
                    );
                  } catch {
                    return Response.json({ ok: false }, { status: 401 });
                  }
                }
                if (url.pathname === "/api/auth/sign-in/pin" && request.method === "POST") {
                  const input = Schema.decodeUnknownSync(signInWithPinInputSchema)(
                    await request.json(),
                  );
                  try {
                    const signed = await signInWithPin(opened, input);
                    return Response.json(
                      { ok: true, user: signed.user },
                      {
                        headers: {
                          "Set-Cookie": buildSessionCookie(signed.token, { secure: false }),
                        },
                      },
                    );
                  } catch {
                    return Response.json({ ok: false }, { status: 401 });
                  }
                }
                if (url.pathname === "/api/auth/lock-session" && request.method === "POST") {
                  signOutSession(opened, request.headers);
                  return Response.json(
                    { ok: true },
                    { headers: { "Set-Cookie": buildClearSessionCookie({ secure: false }) } },
                  );
                }
                return Response.json({ ok: false }, { status: 404 });
              }),
            ),
          );
        } catch {
          return new Response("Vault unavailable", { status: 423 });
        }
      },
    });
    const origin = server.url.origin;
    const post = (route: string, body: unknown, cookie = "") =>
      fetch(`${origin}/api/auth/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
      });
    const session = (cookie: string) =>
      fetch(`${origin}/api/session`, { headers: { Cookie: cookie } });

    assert.equal(
      (await post("sign-in/password", { email, password: "WRONG_SYNTHETIC_PASSWORD" })).status,
      401,
    );
    const signed = await post("sign-in/password", { email, password });
    assert.equal(signed.status, 200);
    const cookie = signed.headers.get("set-cookie");
    assert.ok(cookie);
    assert.ok(cookie.includes("HttpOnly"));
    assert.ok(cookie.includes("SameSite=Lax"));
    const sessionToken = cookie.split(";")[0]!.split("=").slice(1).join("=");
    assert.ok(sessionToken.length >= 32);

    const body = Schema.decodeUnknownSync(NativeSessionStatusSchema)(
      await (await session(cookie)).json(),
    );
    assert.equal(body.authenticated, true);
    assert.equal(body.user?.role, "admin");
    assert.equal(body.user?.email, email);

    assert.equal((await post("lock-session", {}, cookie)).status, 200);
    const afterLock = Schema.decodeUnknownSync(NativeSessionStatusSchema)(
      await (await session(cookie)).json(),
    );
    assert.equal(afterLock.authenticated, false);
    assert.equal(afterLock.user, null);

    const pinSignIn = await post("sign-in/pin", { userId: viewer.id, pin: viewerPin });
    assert.equal(pinSignIn.status, 200);
    for (let attempt = 0; attempt < 5; attempt++) {
      // eslint-disable-next-line no-await-in-loop -- Each failed PIN attempt must update the lockout counter before the next attempt.
      assert.equal((await post("sign-in/pin", { userId: viewer.id, pin: "9999" })).status, 401);
    }
    assert.equal((await post("sign-in/pin", { userId: viewer.id, pin: viewerPin })).status, 401);
    assert.equal(
      (await post("sign-in/password", { userId: viewer.id, password: viewerPassword })).status,
      200,
    );

    const second = (await post("sign-in/password", { email, password })).headers.get("set-cookie");
    assert.ok(second);
    const secondToken = second.split(";")[0]!.split("=").slice(1).join("=");

    const audit = readNativeSystemAudit(vault);
    for (const type of [
      "UserCreated.v1",
      "CredentialCreated.v1",
      "AuthenticationFailed.v1",
      "SessionStarted.v1",
      "SessionRevoked.v1",
      "UserPinLockedOut.v1",
    ])
      assert.ok(audit.some(({ event }) => event.type === type));

    searchNativePatientsWithAudit(
      vault,
      { id: admin.id, name: "Operador sintético", role: "admin" },
      { search: "SYNTHETIC_SEARCH_78af", limit: 7, offset: 0 },
    );
    assert.equal(
      readNativeSystemAudit(vault).filter(({ event }) => event.type === "PatientSearchPerformed.v1")
        .length,
      1,
    );

    const stateBeforeRollback = vault.readSystemState();
    const auditBeforeRollback = readNativeSystemAudit(vault);
    assert.throws(() => {
      vault.transaction((tx) => {
        tx.replaceSystemState(stateBeforeRollback.revision, {
          syntheticRollbackMarker: "SYNTHETIC_ROLLBACK_74af",
        });
        throw new Error("synthetic rollback");
      });
    }, /synthetic rollback/u);
    assert.deepEqual(vault.readSystemState(), stateBeforeRollback);
    assert.deepEqual(readNativeSystemAudit(vault), auditBeforeRollback);

    const nextRecovery = passphrase + "NEW";
    await runtime.runPromise(
      service.rotateMasterPassword(
        { id: admin.id, name: admin.name, role: admin.role },
        passphrase,
        nextRecovery,
      ),
    );
    assert.equal(
      readNativeSystemAudit(vault).filter(({ event }) => event.type === "VaultRecoveryChanged.v1")
        .length,
      1,
    );

    const auditBeforeRebuild = readNativeSystemAudit(vault);
    vault.rebuildProjections(nativeVaultReducer);
    assert.deepEqual(readNativeSystemAudit(vault), auditBeforeRebuild);

    const secretSentinels = [
      email,
      viewerEmail,
      password,
      viewerPassword,
      passphrase,
      nextRecovery,
      created.recoveryKey,
      sessionToken,
      secondToken,
      "SYNTHETIC_SEARCH_78af",
    ];
    const auditJson = JSON.stringify(auditBeforeRebuild);
    const auditDataJson = JSON.stringify(auditBeforeRebuild.map(({ event }) => event.data));
    for (const sentinel of secretSentinels) {
      assert.ok(!auditJson.includes(sentinel));
    }
    for (const identity of [name, viewerName]) {
      assert.ok(!auditDataJson.includes(identity));
    }

    const snapshot = vault.createVerifiedCopy(directory);
    const restored = await openVault(snapshot.path, nextRecovery, { readonly: true });
    try {
      assert.deepEqual(restored.readSystemState(), vault.readSystemState());
    } finally {
      restored.close();
    }

    if (args.includes("--inject-plaintext")) {
      using raw = new Database(path);
      raw.exec("CREATE TABLE plaintext_auth_control(value TEXT)");
      raw.query("INSERT INTO plaintext_auth_control VALUES (?)").run(name);
    }

    let scannedFiles = 0;
    for (const file of readdirSync(directory)) {
      assert.ok(!file.includes(".bak") && !file.includes(".tmp"), "Unexpected temp or backup file");
      const bytes = readFileSync(join(directory, file));
      scannedFiles++;
      const isMeta = file.endsWith(".meta.json");
      const targets = isMeta ? secretSentinels : [...secretSentinels, name, viewerName];
      for (const sentinel of targets) {
        assert.ok(
          !bytes.includes(Buffer.from(sentinel)) &&
            !bytes.includes(Buffer.from(sentinel, "utf16le")),
          "Auth plaintext detected",
        );
      }
    }

    await runtime.runPromise(service.lock(() => Effect.void));
    assert.throws(() => vault.readSystemState(), /closed/u);
    assert.equal((await session(second)).status, 423);
    await assert.rejects(runtime.runPromise(service.unlock("WRONG_SYNTHETIC_RECOVERY")));
    await runtime.runPromise(service.unlock(nextRecovery));
    const reopenedSession = Schema.decodeUnknownSync(NativeSessionStatusSchema)(
      await (await session(second)).json(),
    );
    assert.equal(reopenedSession.authenticated, true);
    assert.equal(reopenedSession.user?.email, email);

    const lifecycleTypes = new Set(
      readNativeSystemAudit(
        await runtime.runPromise(service.withVault((opened) => Effect.succeed(opened))),
      ).map(({ event }) => event.type),
    );
    for (const type of ["VaultInitialized.v1", "VaultLocked.v1", "VaultUnlocked.v1"] as const)
      assert.ok(lifecycleTypes.has(type));

    receipt = {
      authAuditRecorded: true,
      lifecycleAuditRecorded: true,
      searchAuditRecorded: true,
      auditRebuildEquivalent: true,
      auditContainsNoCredentials: true,
      recoveryAuditRecorded: true,
      rollbackAuditAtomic: true,
      pinLockoutVerified: true,
      version: 2,
      scope: "local-envelope-auth-without-better-auth",
      runtime: Bun.version,
      platform: process.platform,
      realHttp: true,
      invalidPasswordRefused: true,
      httpOnly: true,
      signOutRevoked: true,
      lockRefused: true,
      staleHandleRefused: true,
      wrongRecoveryRefused: true,
      reopenSessionValid: true,
      verifiedCopyEquivalent: true,
      plaintextLeaks: 0,
      scannedFiles,
    };
  } finally {
    await server?.stop(true);
    await runtime.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
  assert.ok(!existsSync(directory));
  console.log(
    JSON.stringify({ ...receipt, ownedDirectoryRemoved: true, ownedServerStopped: true }),
  );
}
void main().catch((error) => {
  console.error(
    "Native authentication proof refused:",
    error instanceof Error ? error.message : "",
  );
  process.exitCode = 1;
});
