import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { openVault } from "../src/index";
import { expectNoPlaintext, vaultFixtures } from "./helpers";

const passphrase = "SYNTHETIC_SYSTEM_RECOVERY_7ca61b";
const sentinel = "SYNTHETIC_AUTH_SECRET_8a23fe";

const fixtures = vaultFixtures("pluma-vault-system-", passphrase);
afterEach(fixtures.cleanup);

test("system snapshots support chunking, CAS, verified copies, closed handles and stable auth secrets without plaintext", async () => {
  const { vault, path, directory } = await fixtures.create();
  const secret = vault.authSecret();
  expect(secret.length).toBeGreaterThanOrEqual(43);

  const initial = vault.readSystemState();
  expect(initial.value).toEqual({});
  const value = {
    user: [{ id: "opaque_user", email: sentinel + "@example.invalid", password: sentinel }],
  };
  const next = vault.replaceSystemState(initial.revision, value);
  expect(next).toBe(initial.revision + 1);
  expect(vault.readSystemState()).toEqual({
    revision: next,
    snapshotId: expect.any(String),
    value,
  });

  const copy = vault.createVerifiedCopy(directory);
  const restored = await fixtures.open(copy.path, { readonly: true });
  expect(restored.readSystemState()).toEqual(vault.readSystemState());
  expect(() => restored.replaceSystemState(next, {})).toThrow("readonly");
  for (const file of readdirSync(directory)) {
    expectNoPlaintext(readFileSync(join(directory, file)), [sentinel]);
  }

  const second = await fixtures.open(path);
  expect(second.authSecret()).toBe(secret);
  const stale = second.readSystemState();
  const big = { payload: sentinel.repeat(50000) };
  const chunked = vault.replaceSystemState(stale.revision, big);
  expect(vault.readSystemState().value).toEqual(big);
  expect(() => second.replaceSystemState(stale.revision, { loser: true })).toThrow("conflict");
  vault.replaceSystemState(chunked, {});
  expect(vault.readSystemState().value).toEqual({});
  expect(vault.verify().facts).toBe(0);

  vault.close();
  expect(() => vault.authSecret()).toThrow("closed");
  expect(() => vault.readSystemState()).toThrow("closed");
  expect(() => vault.replaceSystemState(chunked + 1, {})).toThrow("closed");
}, 15_000);

test("tampered system state is refused on live reads and reopen across every table invariant", async () => {
  const { vault, path, directory } = await fixtures.create();
  vault.replaceSystemState(vault.readSystemState().revision, { sentinel });
  vault.close();

  const statements = [
    "DELETE FROM system_manifest",
    "DELETE FROM system_chunks",
    "UPDATE system_chunks SET record=zeroblob(length(record))",
    "UPDATE system_manifest SET revision=revision+1",
    "UPDATE system_chunks SET chunk_index=chunk_index+1",
  ];
  for (let index = 0; index < statements.length; index += 1) {
    const copyPath = join(directory, `tamper-${index}.plumavault`);
    copyFileSync(path, copyPath);
    const opened = await fixtures.open(copyPath);
    {
      using raw = new Database(copyPath);
      raw.exec(statements[index]!);
    }
    expect(() => opened.readSystemState(), statements[index]).toThrow();
    opened.close();
    await expect(openVault(copyPath, passphrase)).rejects.toThrow();
  }
}, 20_000);

test("recovery rewrap requires current secret, preserves keys, and rejects commit if closed mid-rewrap", async () => {
  const { vault, path, directory } = await fixtures.create();
  const secret = vault.authSecret();
  vault.replaceSystemState(vault.readSystemState().revision, { sentinel });
  const before = vault.readSystemState();

  const raceCopy = join(directory, "race.plumavault");
  vault.close();
  copyFileSync(path, raceCopy);

  const live = await fixtures.open(path);
  await expect(
    live.changeRecoveryPassphrase("WRONG_PASSPHRASE_927f", "NEW_SYNTHETIC_PASSPHRASE_75a2"),
  ).rejects.toThrow();
  await live.changeRecoveryPassphrase(passphrase, "NEW_SYNTHETIC_PASSPHRASE_75a2");
  expect(live.readSystemState()).toEqual(before);
  expect(live.authSecret()).toBe(secret);
  live.close();
  await expect(openVault(path, passphrase)).rejects.toThrow();
  const reopened = await fixtures.open(path, undefined, "NEW_SYNTHETIC_PASSPHRASE_75a2");
  expect(reopened.readSystemState()).toEqual(before);
  expect(reopened.authSecret()).toBe(secret);

  const closing = await fixtures.open(raceCopy);
  const pending = closing.changeRecoveryPassphrase(passphrase, "NEW_SYNTHETIC_PASSPHRASE_75a2");
  closing.close();
  await expect(pending).rejects.toThrow("closed");
  const unchanged = await fixtures.open(raceCopy);
  expect(unchanged.readSystemState()).toEqual(before);
}, 20_000);
