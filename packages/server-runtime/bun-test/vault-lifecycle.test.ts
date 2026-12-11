import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, ManagedRuntime } from "effect";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { readNativeSystemAudit } from "@pluma/projections/system-audit";
import { createVault, openVault } from "@pluma/vault-store";
import { VaultLifecycleService, makeVaultLifecycleLayer } from "../src/services/vault-lifecycle";
import { createInitialLocalAdmin } from "../src/auth/local-auth";
import { beginVaultReplacement } from "../src/services/native-vault-files";
import { createSystemOsKeyring, VaultManager, readVaultMeta, vaultMetaPath } from "../src/vault";

const passphrase = "SYNTHETIC_LIFECYCLE_RECOVERY_e27b";
const directories: string[] = [];
const runtimes: ReturnType<typeof makeRuntime>[] = [];

function makeRuntime(path: string) {
  return ManagedRuntime.make(makeVaultLifecycleLayer(path));
}

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-vault-lifecycle-"));
  directories.push(directory);
  const path = join(directory, "clinic.plumavault");
  const runtime = makeRuntime(path);
  runtimes.push(runtime);
  const service = await runtime.runPromise(VaultLifecycleService);
  return { directory, path, runtime, service };
}

test("managed lifecycle creates, audits, drains active ops on lock, refuses wrong recovery and closes on disposal", async () => {
  const { path, runtime, service } = await fixture();
  const initialStatus = await runtime.runPromise(service.status);
  expect(initialStatus.state).toBe("uninitialized");
  await expect(
    runtime.runPromise(service.withVault((vault) => Effect.sync(() => vault.authSecret()))),
  ).rejects.toThrow();

  const created = await runtime.runPromise(service.create(passphrase));
  expect(created.status.state).toBe("unlocked");
  expect(created.recoveryKey.length).toBeGreaterThanOrEqual(52);
  const events = () =>
    runtime.runPromise(
      service.withVault((vault) =>
        Effect.sync(() => readNativeSystemAudit(vault).map(({ event }): string => event.type)),
      ),
    );
  expect(await events()).toEqual(["VaultInitialized.v1"]);

  const held = await runtime.runPromise(service.withVault((vault) => Effect.succeed(vault)));
  await expect(
    runtime.runPromise(service.lock(() => Effect.fail(new Error("permission denied")))),
  ).rejects.toThrow("permission denied");
  expect((await runtime.runPromise(service.status)).state).toBe("unlocked");
  expect(await events()).toEqual(["VaultInitialized.v1"]);

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const active = runtime.runPromise(
    service.withVault((vault) =>
      Effect.tryPromise(async () => {
        entered.resolve();
        await release.promise;
        return vault.readSystemState().revision;
      }),
    ),
  );
  await entered.promise;
  const locking = runtime.runPromise(service.lock(() => Effect.void));
  expect((await runtime.runPromise(service.status)).state).toBe("unlocked");
  release.resolve();
  expect(await active).toBe(2);
  await locking;

  expect(() => held.authSecret()).toThrow("closed");
  await expect(
    runtime.runPromise(service.withVault((vault) => Effect.sync(() => vault.readSystemState()))),
  ).rejects.toThrow();
  const locked = await runtime.runPromise(service.status);
  expect(locked.state).toBe("locked");
  if (locked.state === "locked") {
    expect(locked.initialized).toBe(true);
    expect(locked.manuallyLocked).toBe(true);
    expect(locked.metaMissing).toBe(false);
  }

  await expect(runtime.runPromise(service.unlock("WRONG_SYNTHETIC_PASSPHRASE"))).rejects.toThrow();
  expect((await runtime.runPromise(service.status)).state).toBe("locked");
  const reopened = await runtime.runPromise(service.unlock(passphrase));
  expect(reopened.state).toBe("unlocked");
  if (reopened.state === "unlocked" && created.status.state === "unlocked") {
    expect(reopened.vaultId).toBe(created.status.vaultId);
  }
  expect((await events()).toSorted()).toEqual(
    ["VaultInitialized.v1", "VaultLocked.v1", "VaultUnlocked.v1"].toSorted(),
  );

  const reopenedHandle = await runtime.runPromise(
    service.withVault((vault) => Effect.succeed(vault)),
  );
  await runtime.dispose();
  expect(() => reopenedHandle.readSystemState()).toThrow("closed");
  await expect(Effect.runPromise(service.status)).rejects.toThrow();
  await expect(Effect.runPromise(service.unlock(passphrase))).rejects.toThrow();
  const raw = await openVault(path, passphrase);
  try {
    expect(
      readNativeSystemAudit(raw).filter(({ event }) => event.type === "VaultLocked.v1"),
    ).toHaveLength(2);
  } finally {
    raw.close();
  }
}, 15000);

test("concurrent status keeps a vault locked when its clinical replay fails", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-vault-open-status-"));
  directories.push(directory);
  const path = join(directory, "clinic.plumavault");
  const manager = new VaultManager(path);
  const { vault } = await manager.createVault({ masterPassword: passphrase });
  vault.appendSystem(
    prepareSystemAudit({ type: "VaultLocked.v1", actor: null, data: {} }, crypto.randomUUID()),
    { version: 1, reduce: () => ({ value: {}, lookups: [] }) },
  );
  manager.lock();

  const started = Promise.withResolvers<void>();
  const statusRead = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let first = true;
  const runtime = ManagedRuntime.make(
    makeVaultLifecycleLayer(path, {
      osKeyring: {
        ...createSystemOsKeyring(),
        async checkAvailability() {
          if (first) {
            first = false;
            started.resolve();
            await release.promise;
          } else statusRead.resolve();
          return { available: false, reason: null };
        },
      },
    }),
  );
  runtimes.push(runtime);
  const service = await runtime.runPromise(VaultLifecycleService);
  const unlock = runtime.runPromise(service.unlock(passphrase));
  await started.promise;
  const status = runtime.runPromise(service.status);
  await statusRead.promise;
  release.resolve();
  await expect(unlock).rejects.toThrow();
  expect((await status).state).toBe("locked");
}, 15000);

test("runtime disposal during an asynchronous unlock cannot publish a late unlocked handle", async () => {
  const { path, runtime, service } = await fixture();
  await runtime.runPromise(service.create(passphrase));
  await runtime.runPromise(service.lock(() => Effect.void));
  const opening = runtime.runPromise(service.unlock(passphrase));
  await runtime.dispose();
  await expect(opening).rejects.toThrow();
  await expect(Effect.runPromise(service.status)).rejects.toThrow();
  const reopened = await openVault(path, passphrase);
  try {
    expect(reopened.readSystemState().revision).toBe(2);
    expect(reopened.readSystemState().value).toMatchObject({
      version: 2,
      users: [],
      sessions: [],
      securitySettings: { inactivityTimeoutMinutes: null, exposeProfilesOnLan: false },
    });
  } finally {
    reopened.close();
  }
});

test("an interrupted cross-vault restore pairs the activated database with its unlock metadata", async () => {
  const { directory, path, runtime, service } = await fixture();
  await runtime.runPromise(service.create(passphrase));
  await runtime.dispose();
  const original = await openVault(path, passphrase, { readonly: true });
  const previousCheckpoint = original.verify().checkpoint;
  original.close();
  const metaPath = vaultMetaPath(path);
  const previousMeta = readFileSync(metaPath);
  const nextPassword = "SYNTHETIC_REPLACEMENT_LIFECYCLE_c834";
  const staged = join(directory, ".restore-next-" + crypto.randomUUID() + ".plumavault");
  const candidate = new VaultManager(staged, { metaPath: join(directory, "source.meta.json") });
  const { vault } = await candidate.createVault({ masterPassword: nextPassword });
  const nextCheckpoint = vault.verify().checkpoint;
  const nextMeta = readFileSync(candidate.metaPath);
  candidate.lock();
  const stagedMeta = readVaultMeta(candidate.metaPath);
  if (!stagedMeta) throw new Error("Missing replacement metadata");

  beginVaultReplacement(
    path,
    staged,
    crypto.randomUUID(),
    previousCheckpoint,
    nextCheckpoint,
    metaPath,
    stagedMeta,
  );
  writeFileSync(metaPath, previousMeta);

  const restarted = makeRuntime(path);
  runtimes.push(restarted);
  const reopened = await restarted.runPromise(VaultLifecycleService);
  expect(await restarted.runPromise(reopened.status)).toMatchObject({
    state: "locked",
    vaultId: nextCheckpoint.vaultId,
  });
  expect(readFileSync(metaPath)).toEqual(nextMeta);
  expect(await restarted.runPromise(reopened.unlock(nextPassword))).toMatchObject({
    state: "unlocked",
    vaultId: nextCheckpoint.vaultId,
  });
  expect(existsSync(path + ".restore-journal")).toBe(false);
}, 15000);

test("legacy vault files without vault.meta.json fail closed on unlock", async () => {
  const { directory, path, runtime, service } = await fixture();
  const legacy = await createVault(path, passphrase);
  legacy.close();
  expect(existsSync(join(directory, "vault.meta.json"))).toBe(false);
  const status = await runtime.runPromise(service.status);
  expect(status.state).toBe("locked");
  if (status.state === "locked") expect(status.metaMissing).toBe(true);
  await expect(runtime.runPromise(service.unlock(passphrase))).rejects.toThrow();
});

test("vault creation can retry after its metadata directory becomes available", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-vault-create-"));
  directories.push(directory);
  const path = join(directory, "clinic.plumavault");
  const metaDirectory = join(directory, "meta");
  const manager = new VaultManager(path, { metaPath: join(metaDirectory, "vault.meta.json") });
  await expect(manager.createVault({ masterPassword: passphrase })).rejects.toThrow();
  expect(existsSync(path)).toBe(false);
  mkdirSync(metaDirectory);
  try {
    const { status } = await manager.createVault({ masterPassword: passphrase });
    expect(status.state).toBe("unlocked");
  } finally {
    manager.lock();
  }
});

test("first-run identity is staged before publication and unchanged profiles leave metadata in place", async () => {
  const { path, runtime, service } = await fixture();
  const metaPath = vaultMetaPath(path);
  const createAdmin = (vault: Parameters<typeof createInitialLocalAdmin>[0]) =>
    createInitialLocalAdmin(vault, { name: "Pessoa Sintética", password: passphrase });

  await expect(
    runtime.runPromise(
      service.create(passphrase, async (vault) => {
        await createAdmin(vault);
        throw new Error("Synthetic onboarding interruption");
      }),
    ),
  ).rejects.toThrow();
  expect(existsSync(path)).toBe(false);
  expect(existsSync(metaPath)).toBe(false);
  expect(existsSync(path + ".create-journal")).toBe(false);
  expect((await runtime.runPromise(service.status)).state).toBe("uninitialized");

  const created = await runtime.runPromise(service.create(passphrase, createAdmin));
  expect(created.status).toMatchObject({
    state: "unlocked",
    publicProfiles: [{ displayName: "Pessoa Sintética" }],
  });
  expect(created.recoveryKey.length).toBeGreaterThanOrEqual(52);
  const inode = statSync(metaPath, { bigint: true }).ino;
  await runtime.runPromise(service.lock(() => Effect.void));
  const opened = await runtime.runPromise(service.unlock(passphrase));
  expect(opened).toMatchObject({
    state: "unlocked",
    publicProfiles: [{ id: created.prepared?.id }],
  });
  expect(statSync(metaPath, { bigint: true }).ino).toBe(inode);
}, 15000);

test("restart rolls back only the database linked by an unfinished creation", async () => {
  const { path, runtime, service } = await fixture();
  const { status } = await runtime.runPromise(service.create(passphrase));
  if (status.state !== "unlocked") throw new Error("Missing synthetic vault");
  await runtime.dispose();
  const metaPath = vaultMetaPath(path);
  const journal = path + ".create-journal";
  const staged = path + ".create-" + status.vaultId + ".plumavault";
  const meta = readFileSync(metaPath);
  const database = readFileSync(path);
  const restart = async () => {
    const next = makeRuntime(path);
    try {
      const lifecycle = await next.runPromise(VaultLifecycleService);
      return await next.runPromise(lifecycle.status);
    } finally {
      await next.dispose();
    }
  };
  linkSync(path, staged);
  writeFileSync(journal, meta);
  expect((await restart()).state).toBe("locked");
  expect(readFileSync(path)).toEqual(database);
  expect(readFileSync(metaPath)).toEqual(meta);
  expect(existsSync(staged)).toBe(false);

  renameSync(metaPath, journal);
  linkSync(path, staged);
  expect((await restart()).state).toBe("uninitialized");
  expect(existsSync(path)).toBe(false);
  expect(existsSync(journal)).toBe(false);

  writeFileSync(journal, meta);
  writeFileSync(staged, database);
  writeFileSync(path, "SYNTHETIC_PREEXISTING_FILE");
  expect((await restart()).state).toBe("locked");
  expect(readFileSync(path, "utf8")).toBe("SYNTHETIC_PREEXISTING_FILE");
  expect(existsSync(staged)).toBe(false);
});
