import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Effect, ManagedRuntime } from "effect";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { publishCheckpoint } from "@pluma/vault-store";
import { VaultLifecycleService, makeVaultLifecycleLayer } from "../src/services/vault-lifecycle";
import {
  VaultManager,
  buildVaultMetaForKey,
  createSystemOsKeyring,
  vaultMetaPath,
  writeVaultMetaAtomic,
} from "../src/vault";

import { runtimeFixtures } from "./helpers";

const fixtures = runtimeFixtures();
afterEach(fixtures.cleanup);
const passphrase = "SYNTHETIC_ANCHOR_RECOVERY_b786";

function runtime(path: string, checkpointPath: string) {
  return fixtures.trackRuntime(
    ManagedRuntime.make(makeVaultLifecycleLayer(path, { checkpointPath })),
  );
}

function location() {
  const { directory, path } = fixtures.location("pluma-lifecycle-anchor-");
  return { path, checkpointPath: join(directory, "minimum.plumacheckpoint") };
}

test("a configured minimum checkpoint is mandatory before create or unlock and re-read on every unlock", async () => {
  const { path, checkpointPath } = location();
  const initial = runtime(path, checkpointPath);
  const locked = await initial.runPromise(VaultLifecycleService);
  await expect(initial.runPromise(locked.create(passphrase))).rejects.toThrow();
  expect(existsSync(path)).toBe(false);

  const manager = new VaultManager(path);
  await expect(manager.createVault({ masterPassword: passphrase })).rejects.toThrow();
  await initial.dispose();
  const created = await manager.createVault({ masterPassword: passphrase });
  const checkpoint = readFileSync(publishCheckpoint(created.vault, dirname(path)).path);
  manager.lock();

  const value = runtime(path, checkpointPath);
  const service = await value.runPromise(VaultLifecycleService);
  await expect(value.runPromise(service.unlock(passphrase))).rejects.toThrow();
  expect((await value.runPromise(service.status)).state).toBe("locked");

  writeFileSync(checkpointPath, checkpoint);
  expect((await value.runPromise(service.unlock(passphrase))).state).toBe("unlocked");
  await value.runPromise(service.lock(() => Effect.void));

  writeFileSync(checkpointPath, "{}");
  await expect(value.runPromise(service.unlock(passphrase))).rejects.toThrow();

  writeFileSync(checkpointPath, checkpoint);
  await value.runPromise(service.unlock(passphrase));
  await value.runPromise(service.lock(() => Effect.void));

  rmSync(checkpointPath);
  await expect(value.runPromise(service.unlock(passphrase))).rejects.toThrow();
  expect((await value.runPromise(service.status)).state).toBe("locked");
}, 15000);

test("rollback refusal leaves the vault locked and creates no unlock audit fact or source mutation", async () => {
  const { path, checkpointPath } = location();
  const manager = new VaultManager(path);
  const created = await manager.createVault({ masterPassword: passphrase });
  const oldDirectory = fixtures.tempDir("pluma-lifecycle-anchor-old-");
  const old = created.vault.createVerifiedCopy(oldDirectory);
  const built = await created.vault.withMasterKey((vmk) =>
    buildVaultMetaForKey({
      vaultId: created.vault.vaultId,
      vmk,
      masterPassword: passphrase,
      osKeyring: createSystemOsKeyring(),
    }),
  );
  writeVaultMetaAtomic(vaultMetaPath(old.path), built.meta);
  created.vault.append(
    preparePatientRegistration(
      { id: "synthetic_actor", name: "Médica sintética", role: "clinician" },
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente sintético",
          documentId: "93541134780",
          dateOfBirth: "1990-02-01",
          sexGender: "not_disclosed",
          phone: "",
          email: "",
          address: "",
          notes: "",
        },
      },
    ),
    nativeVaultReducer,
  );
  writeFileSync(checkpointPath, readFileSync(publishCheckpoint(created.vault, dirname(path)).path));
  manager.lock();
  const before = readFileSync(old.path);
  const value = runtime(old.path, checkpointPath);
  const service = await value.runPromise(VaultLifecycleService);
  await expect(value.runPromise(service.unlock(passphrase))).rejects.toThrow();
  expect((await value.runPromise(service.status)).state).toBe("locked");
  await expect(
    value.runPromise(service.withVault(() => Effect.succeed("unexpected"))),
  ).rejects.toThrow();
  expect(readFileSync(old.path)).toEqual(before);
  const reopened = await fixtures.open(old.path, passphrase, { readonly: true });
  expect(reopened.verify().facts).toBe(0);
});
