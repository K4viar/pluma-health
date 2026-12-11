import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createVault, openVault, publishSnapshot, restoreSnapshot } from "../src/index";
import type { Vault } from "../src/index";
import { command, passphrase, reducer, sentinels } from "./helpers";

const directories: string[] = [];
const handles: Vault[] = [];
afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-snapshot-"));
  directories.push(directory);
  const staging = join(directory, "local");
  const destination = join(directory, "transport");
  mkdirSync(staging);
  mkdirSync(destination);
  const vault = await createVault(join(directory, "clinic.plumavault"), passphrase);
  handles.push(vault);
  const first = vault.append(command(), reducer);
  return { directory, staging, destination, vault, first };
}
function hash(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test("active-vault snapshot is self-contained, immutable, sanitizes untrusted padding and restores exact history, projections and identity state", async () => {
  const { directory, staging, destination, vault, first } = await fixture();
  vault.replaceSystemState(1, { identity: "ENCRYPTED_IDENTITY_SNAPSHOT_SENTINEL" });
  const history = vault.readStream(first.streamId);
  const projection = vault.readProjection(first.streamId);
  const identity = vault.readSystemState();

  const beforeFail = vault.verify();
  await expect(publishSnapshot(vault, staging, join(destination, "absent"))).rejects.toThrow();
  expect(readdirSync(staging)).toEqual([]);
  expect(readdirSync(destination)).toEqual([]);
  expect(vault.verify()).toEqual(beforeFail);

  const snapshot = await publishSnapshot(vault, staging, destination);
  expect(readFileSync(snapshot.path).subarray(0, 4).toString("hex")).toBe("28b52ffd");
  expect(await publishSnapshot(vault, staging, destination)).toEqual(snapshot);
  expect(hash(snapshot.path)).toBe(snapshot.sha256);
  expect(snapshot.checkpoint).toEqual(vault.verify().checkpoint);
  expect(readdirSync(staging)).toEqual([]);
  expect(readdirSync(destination)).toEqual([basename(snapshot.path)]);
  for (const sentinel of [...sentinels, "ENCRYPTED_IDENTITY_SNAPSHOT_SENTINEL"]) {
    const bytes = readFileSync(snapshot.path);
    expect(bytes.includes(Buffer.from(sentinel))).toBe(false);
    expect(bytes.includes(Buffer.from(sentinel, "utf16le"))).toBe(false);
  }

  const padded = join(directory, "padded.plumavault");
  const marker = "UNTRUSTED_PLAINTEXT_RESTORE_PADDING_9c27";
  const paddedSqlite = Buffer.concat([
    Bun.zstdDecompressSync(readFileSync(snapshot.path)),
    Buffer.from(marker),
  ]);
  writeFileSync(padded, Bun.zstdCompressSync(paddedSqlite));
  const paddedTarget = join(directory, "sanitized.plumavault");
  await restoreSnapshot(padded, passphrase, paddedTarget, { sha256: hash(padded) });
  expect(readFileSync(paddedTarget).includes(Buffer.from(marker))).toBe(false);

  vault.append(
    command({
      scopeId: first.scopeId,
      streamId: first.streamId,
      expectedHead: first.head,
      type: "PatientDemographicsCorrected.v1",
      payload: { fullName: "Later", cpf: sentinels[1], note: "Later" },
    }),
    reducer,
  );
  expect(hash(snapshot.path)).toBe(snapshot.sha256);

  const target = join(directory, "restored.plumavault");
  const receipt = await restoreSnapshot(snapshot.path, passphrase, target, {
    sha256: snapshot.sha256,
    checkpoint: snapshot.checkpoint,
  });
  expect(receipt.sourceSha256).toBe(snapshot.sha256);
  expect(hash(target)).toBe(receipt.sha256);
  const restored = await openVault(target, passphrase);
  handles.push(restored);
  expect(restored.readStream(first.streamId)).toEqual(history);
  expect(restored.readProjection(first.streamId)).toEqual(projection);
  expect(restored.readSystemState()).toEqual(identity);
  expect(restored.authSecret()).toBe(vault.authSecret());

  const rollbackTarget = join(directory, "rollback.plumavault");
  await expect(
    restoreSnapshot(snapshot.path, passphrase, rollbackTarget, {
      checkpoint: vault.verify().checkpoint,
    }),
  ).rejects.toThrow();
  expect(existsSync(rollbackTarget)).toBe(false);
}, 20000);

test("restore and publication refuse collisions, wrong secrets, tampered ciphertext, symlinks, non-files, sidecars and corrupt projections", async () => {
  const { directory, staging, destination, vault } = await fixture();
  const snapshot = await publishSnapshot(vault, staging, destination);
  const original = hash(snapshot.path);

  const existing = join(directory, "existing.plumavault");
  writeFileSync(existing, "existing owned file");
  await expect(restoreSnapshot(snapshot.path, passphrase, existing)).rejects.toThrow();
  expect(readFileSync(existing, "utf8")).toBe("existing owned file");
  await expect(restoreSnapshot(snapshot.path, passphrase, vault.path)).rejects.toThrow();

  const refused = join(directory, "refused.plumavault");
  await expect(restoreSnapshot(snapshot.path, "WRONG_SECRET", refused)).rejects.toThrow();
  await expect(
    restoreSnapshot(snapshot.path, passphrase, refused, { sha256: "0".repeat(64) }),
  ).rejects.toThrow();
  await expect(restoreSnapshot(directory, passphrase, refused)).rejects.toThrow();
  await expect(
    restoreSnapshot(snapshot.path, passphrase, refused, { sha256: "not-a-digest" }),
  ).rejects.toThrow();
  await expect(restoreSnapshot(snapshot.path, passphrase, refused + ".partial")).rejects.toThrow();
  await expect(restoreSnapshot(vault.path, passphrase, refused)).rejects.toThrow();

  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const blocked = join(directory, "blocked" + suffix + ".plumavault");
    writeFileSync(blocked + suffix, "owned synthetic sidecar");
    await expect(restoreSnapshot(snapshot.path, passphrase, blocked)).rejects.toThrow();
    expect(existsSync(blocked)).toBe(false);
  }

  const corrupt = join(directory, "corrupt.plumavault");
  const archive = readFileSync(snapshot.path);
  writeFileSync(corrupt, Buffer.concat([archive, Buffer.from("trailing garbage")]));
  await expect(restoreSnapshot(corrupt, passphrase, refused)).rejects.toThrow();
  writeFileSync(corrupt, archive.subarray(0, 200));
  await expect(restoreSnapshot(corrupt, passphrase, refused)).rejects.toThrow();

  const tampered = join(directory, "tampered.plumavault");
  writeFileSync(tampered, Bun.zstdDecompressSync(readFileSync(snapshot.path)));
  {
    using db = new Database(tampered);
    db.exec("UPDATE encrypted_projections SET record=zeroblob(length(record))");
  }
  writeFileSync(tampered, Bun.zstdCompressSync(readFileSync(tampered)));
  await expect(
    restoreSnapshot(tampered, passphrase, refused, { sha256: hash(tampered) }),
  ).rejects.toThrow();

  const authentic = join(directory, "authentic.plumavault");
  writeFileSync(authentic, readFileSync(snapshot.path));
  writeFileSync(snapshot.path, "owned synthetic collision");
  await expect(publishSnapshot(vault, staging, destination)).rejects.toThrow();
  expect(readFileSync(snapshot.path, "utf8")).toBe("owned synthetic collision");

  rmSync(snapshot.path);
  symlinkSync(authentic, snapshot.path, "file");
  await expect(publishSnapshot(vault, staging, destination)).rejects.toThrow();
  expect(lstatSync(snapshot.path).isSymbolicLink()).toBe(true);
  expect(hash(authentic)).toBe(original);
  await expect(restoreSnapshot(snapshot.path, passphrase, refused)).rejects.toThrow();
  expect(existsSync(refused)).toBe(false);

  {
    using db = new Database(vault.path);
    db.exec("UPDATE encrypted_projections SET record=zeroblob(length(record))");
  }
  const cleanDest = join(directory, "clean-dest");
  mkdirSync(cleanDest);
  await expect(publishSnapshot(vault, staging, cleanDest)).rejects.toThrow();
  expect(readdirSync(cleanDest)).toEqual([]);
  expect(readdirSync(staging)).toEqual([]);
}, 20000);

test("concurrent restores publish exactly one verified target and snapshot authentication binds mutable identity state", async () => {
  const { directory, staging, destination, vault } = await fixture();
  vault.replaceSystemState(1, { identity: "old synthetic identity" });
  const old = await publishSnapshot(vault, staging, destination);
  vault.replaceSystemState(2, { identity: "new synthetic identity" });
  const current = await publishSnapshot(vault, staging, destination);
  expect(current.checkpoint).toEqual(old.checkpoint);

  const tampered = join(directory, "mixed-state.plumavault");
  writeFileSync(tampered, Bun.zstdDecompressSync(readFileSync(current.path)));
  const oldSqlite = join(directory, "old-unpacked.plumavault");
  writeFileSync(oldSqlite, Bun.zstdDecompressSync(readFileSync(old.path)));
  {
    using db = new Database(tampered);
    db.query("ATTACH DATABASE ? AS old_snapshot").run(oldSqlite);
    db.exec(
      "DELETE FROM system_chunks; INSERT INTO system_chunks SELECT * FROM old_snapshot.system_chunks; DELETE FROM system_manifest; INSERT INTO system_manifest SELECT * FROM old_snapshot.system_manifest",
    );
  }
  const mixedTarget = join(directory, "mixed-refused.plumavault");
  writeFileSync(tampered, Bun.zstdCompressSync(readFileSync(tampered)));
  await expect(
    restoreSnapshot(tampered, passphrase, mixedTarget, {
      sha256: hash(tampered),
      checkpoint: current.checkpoint,
    }),
  ).rejects.toThrow("integrity");
  expect(existsSync(mixedTarget)).toBe(false);

  const winnerTarget = join(directory, "one-winner.plumavault");
  const results = await Promise.allSettled([
    restoreSnapshot(current.path, passphrase, winnerTarget),
    restoreSnapshot(current.path, passphrase, winnerTarget),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
  const winner = results.find((result) => result.status === "fulfilled");
  if (!winner || winner.status !== "fulfilled") throw new Error("No restore winner");
  expect(winner.value.sourceSha256).toBe(current.sha256);
  expect(hash(winnerTarget)).toBe(winner.value.sha256);
  const restored = await openVault(winnerTarget, passphrase, { readonly: true });
  handles.push(restored);
  expect(restored.verify()).toEqual(vault.verify());
  expect(readdirSync(directory).some((name) => name.startsWith(".restore-"))).toBe(false);
}, 20000);
