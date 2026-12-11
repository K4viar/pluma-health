import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault, openVault } from "../src/index";
import type { Vault } from "../src/index";
import * as storage from "../src/index";
import { canonicalBytes } from "@pluma/vault-crypto";
import { command, passphrase, reducer, sentinels } from "./helpers";

const directories: string[] = [];
const handles: Vault[] = [];
afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-checkpoint-"));
  directories.push(directory);
  const path = join(directory, "clinic.plumavault");
  const vault = await createVault(path, passphrase);
  handles.push(vault);
  return { directory, path, vault };
}
async function load(path: string, checkpoint?: unknown) {
  const vault = await openVault(path, passphrase, {
    readonly: true,
    ...(checkpoint === undefined ? {} : { checkpoint }),
  });
  handles.push(vault);
  return vault;
}
function hash(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test("rollback refusal, prefix checkpoints, divergent forks and immutable checkpoint publication work end to end", async () => {
  const { directory, path, vault } = await fixture();
  const genesis = vault.verify().checkpoint;
  const original = vault.append(command(), reducer);
  const old = vault.createVerifiedCopy(directory);
  const oldHash = hash(old.path);
  const seq1 = vault.verify().checkpoint;

  expect(vault.verifyCheckpoint(genesis)).toEqual({ throughGlobalSeq: 0, currentGlobalSeq: 1 });
  expect(vault.verifyCheckpoint(seq1)).toEqual({ throughGlobalSeq: 1, currentGlobalSeq: 1 });

  const published = storage.publishCheckpoint(vault, directory);
  const bytes = readFileSync(published.path);
  expect(bytes.toString("hex")).toBe(canonicalBytes(seq1).toString("hex"));
  expect(bytes.length).toBeGreaterThan(4096);
  expect(bytes.length).toBeLessThan(8192);
  for (const sentinel of sentinels) expect(bytes.includes(Buffer.from(sentinel))).toBe(false);
  expect(storage.readCheckpoint(published.path)).toEqual(seq1);
  expect(published.sha256).toBe(hash(published.path));
  expect(storage.publishCheckpoint(vault, directory)).toEqual(published);
  expect((await load(path, storage.readCheckpoint(published.path))).verify().facts).toBe(1);

  writeFileSync(published.path, "collision");
  expect(() => storage.publishCheckpoint(vault, directory)).toThrow();
  expect(readFileSync(published.path, "utf8")).toBe("collision");
  expect(readdirSync(directory).some((name) => name.endsWith(".partial"))).toBe(false);

  vault.append(
    command({
      scopeId: original.scopeId,
      streamId: original.streamId,
      expectedHead: original.head,
      type: "PatientDemographicsCorrected.v1",
      payload: { fullName: "Synthetic correction", cpf: sentinels[1], note: sentinels[2] },
    }),
    reducer,
  );
  const newer = vault.verify().checkpoint;
  expect((await load(old.path)).verify().facts).toBe(1);
  await expect(load(old.path, newer)).rejects.toThrow("integrity");
  expect(hash(old.path)).toBe(oldHash);

  const reopenedFork = await openVault(old.path, passphrase);
  handles.push(reopenedFork);
  reopenedFork.append(
    command({ payload: { fullName: "Synthetic fork", cpf: "different", note: "other" } }),
    reducer,
  );
  expect(vault.verify().facts).toBe(reopenedFork.verify().facts);
  expect(() => reopenedFork.verifyCheckpoint(newer)).toThrow("integrity");
  expect(() => vault.verifyCheckpoint(reopenedFork.verify().checkpoint)).toThrow("integrity");

  vault.close();
  expect(() => vault.verifyCheckpoint(newer)).toThrow("closed");
}, 15000);

test("checkpoint tampering, parser bounds and corrupt local projections fail closed", async () => {
  const { directory, path, vault } = await fixture();
  const other = await fixture();
  const checkpoint = vault.verify().checkpoint;

  for (const bad of [
    null,
    {},
    [],
    { ...checkpoint, version: 1 },
    { ...checkpoint, extra: "secret" },
    { ...checkpoint, throughGlobalSeq: -1 },
    { ...checkpoint, throughGlobalSeq: Number.MAX_SAFE_INTEGER + 1 },
    { ...checkpoint, signature: "A".repeat(86) },
    { ...checkpoint, merkleRoot: "A".repeat(43) },
    { ...checkpoint, signerDeviceId: other.vault.verify().checkpoint.signerDeviceId },
    other.vault.verify().checkpoint,
  ]) {
    expect(() => vault.verifyCheckpoint(bad)).toThrow("integrity");
  }
  expect(vault.verifyCheckpoint(checkpoint).currentGlobalSeq).toBe(0);

  const badFile = join(directory, "bad.plumacheckpoint");
  for (const bytes of [
    Buffer.alloc(8193),
    Buffer.from("{"),
    Buffer.from(JSON.stringify(checkpoint, null, 2)),
    Buffer.from("null"),
    Buffer.alloc(0),
  ]) {
    writeFileSync(badFile, bytes);
    expect(() => storage.readCheckpoint(badFile)).toThrow();
  }
  expect(() => storage.readCheckpoint(directory)).toThrow();
  expect(() => storage.readCheckpoint(join(directory, "missing.plumacheckpoint"))).toThrow();
  expect(existsSync(badFile)).toBe(true);

  vault.append(command(), reducer);
  const current = vault.verify().checkpoint;
  using raw = new Database(path);
  raw.exec("UPDATE encrypted_projections SET record=zeroblob(length(record))");
  expect(() => vault.verifyCheckpoint(current)).toThrow();
  expect(() => storage.publishCheckpoint(vault, directory)).toThrow();
}, 15000);
