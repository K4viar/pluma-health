import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault, openVault, publishSnapshot, restoreSnapshot } from "../src/index";
import type { Vault } from "../src/index";
import { command, passphrase, reducer, sentinels } from "./helpers";

const directories: string[] = [];
const handles: Vault[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-native-blobs-"));
  directories.push(directory);
  const vault = await createVault(join(directory, "clinic.plumavault"), passphrase);
  handles.push(vault);
  const patient = vault.append(command(), reducer);
  return { directory, vault, scopeId: patient.scopeId, blobId: crypto.randomUUID() };
}
function modify(path: string, work: (database: Database) => void) {
  using db = new Database(path);
  const triggers = db
    .query<{ name: string; sql: string }, []>(
      "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND (tbl_name='encrypted_blobs' OR tbl_name='blob_manifests')",
    )
    .all();
  for (const trigger of triggers) db.exec('DROP TRIGGER "' + trigger.name + '"');
  work(db);
  for (const trigger of triggers) db.exec(trigger.sql);
}
function* brokenBlobSource() {
  yield Buffer.alloc(65536, 42);
  throw new Error("synthetic iterator failure");
}

test("chunked blobs round trip without plaintext, roll back failed iterations, enforce immutability and survive snapshots", async () => {
  const { directory, vault, scopeId, blobId } = await fixture();
  const before = vault.verify();
  expect(() => vault.writeBlob(scopeId, blobId, brokenBlobSource())).toThrow();
  expect(() => vault.blobInfo(blobId)).toThrow();
  expect(vault.verify()).toEqual(before);

  const content = Buffer.from(("SYNTHETIC_BLOB_PAYLOAD_çã_" + sentinels[0]).repeat(5000));
  const info = vault.writeBlob(scopeId, blobId, [
    content.subarray(0, 7),
    content.subarray(7, 100003),
    content.subarray(100003),
  ]);
  expect(info.bytes).toBe(content.length);
  expect(info.chunks).toBe(Math.ceil(content.length / 65536));
  expect(info.digest).toBe(createHash("sha256").update(content).digest("base64url"));
  expect(vault.readBlob(blobId)).toEqual(content);
  expect(() => vault.writeBlob(scopeId, blobId, [content])).toThrow();
  for (const name of readdirSync(directory)) {
    expect(
      readFileSync(join(directory, name)).includes(Buffer.from("SYNTHETIC_BLOB_PAYLOAD")),
    ).toBe(false);
  }

  {
    using db = new Database(vault.path);
    for (const table of ["encrypted_blobs", "blob_manifests"]) {
      expect(() => db.exec("UPDATE " + table + " SET record=zeroblob(length(record))")).toThrow();
      expect(() => db.exec("DELETE FROM " + table)).toThrow();
      expect(() =>
        db.exec("INSERT OR REPLACE INTO " + table + " SELECT * FROM " + table),
      ).toThrow();
    }
  }

  const local = join(directory, "local");
  const destination = join(directory, "snapshots");
  mkdirSync(local);
  mkdirSync(destination);
  const snapshot = await publishSnapshot(vault, local, destination);
  const target = join(directory, "restored.plumavault");
  await restoreSnapshot(snapshot.path, passphrase, target);
  const restored = await openVault(target, passphrase);
  handles.push(restored);
  expect(restored.readBlob(blobId)).toEqual(content);
  expect(restored.blobInfo(blobId)).toEqual(info);
}, 15000);

test("large blobs use fixed-size authenticated chunks and bounded aggregate reads", async () => {
  const { vault, scopeId, blobId } = await fixture();
  const block = Buffer.alloc(65536, 173);
  const hash = createHash("sha256");
  function* source() {
    for (let i = 0; i < 192; i++) {
      hash.update(block);
      yield block;
    }
  }
  const info = vault.writeBlob(scopeId, blobId, source());
  expect(info.bytes).toBe(12 * 1024 * 1024);
  expect(() => vault.readBlob(blobId)).toThrow("input");
  const recovered = createHash("sha256");
  let count = 0;
  for (const chunk of vault.readBlobChunks(blobId)) {
    expect(chunk.length).toBe(65536);
    recovered.update(chunk);
    chunk.fill(0);
    count++;
  }
  expect(count).toBe(192);
  expect(recovered.digest("hex")).toBe(hash.digest("hex"));
  expect(() => vault.readBlob(blobId, Number.NaN)).toThrow();
}, 15000);

test("audio ranges reopen from the authenticated recording and reject damaged selected chunks", async () => {
  const { vault, scopeId, blobId } = await fixture();
  const bytes = Buffer.from(Uint8Array.from({ length: 150000 }, (_, index) => index % 251));
  vault.writeBlob(scopeId, blobId, [bytes], {
    retentionPolicy: "ephemeral_audio",
    ttlSeconds: 3600,
  });
  const sibling = crypto.randomUUID();
  vault.writeBlob(scopeId, sibling, [bytes], {
    retentionPolicy: "ephemeral_audio",
    ttlSeconds: 3600,
  });
  const start = 63000,
    end = 71000;
  expect(vault.readAudioRange(blobId, start, end)).toEqual(bytes.subarray(start, end));
  vault.close();
  const reopened = await openVault(vault.path, passphrase);
  handles.push(reopened);
  const audioPath = reopened.path + "." + reopened.vaultId + "." + blobId + ".audio";
  const encrypted = readFileSync(audioPath);
  copyFileSync(reopened.path + "." + reopened.vaultId + "." + sibling + ".audio", audioPath);
  expect(() => reopened.readAudioRange(blobId, start, end)).toThrow("integrity");
  const corruptFooter = Buffer.from(encrypted);
  corruptFooter[corruptFooter.length - 1] = corruptFooter.at(-1)! ^ 1;
  writeFileSync(audioPath, corruptFooter);
  expect(() => reopened.readAudioRange(blobId, start, end)).toThrow("integrity");
  expect(() => reopened.readBlob(blobId)).toThrow("integrity");
  writeFileSync(audioPath, encrypted.subarray(0, -1));
  expect(() => reopened.readAudioRange(blobId, start, end)).toThrow("integrity");
  writeFileSync(audioPath, Buffer.concat([encrypted, Buffer.alloc(4)]));
  expect(() => reopened.readAudioRange(blobId, start, end)).toThrow("integrity");
  const second = 4 + encrypted.readUInt32BE();
  const field = '"ciphertext":"';
  const position = encrypted.indexOf(field, second);
  expect(position).toBeGreaterThan(second);
  const value = position + field.length;
  encrypted[value] = encrypted[value] === 65 ? 66 : 65;
  writeFileSync(audioPath, encrypted);
  expect(reopened.readAudioRange(blobId, 0, 128)).toEqual(bytes.subarray(0, 128));
  expect(() => reopened.readAudioRange(blobId, start, end)).toThrow("integrity");
  expect(() => reopened.readBlob(blobId)).toThrow("integrity");
});

test("blob ciphertext, missing chunk and manifest corruption fail closed before recovery", async () => {
  const { directory, vault, scopeId, blobId } = await fixture();
  vault.writeBlob(scopeId, blobId, [Buffer.alloc(131073, 91)]);
  const sourcePath = vault.path;
  vault.close();

  for (const mutation of ["ciphertext", "missing", "manifest"] as const) {
    const copyPath = join(directory, `corrupt-${mutation}.plumavault`);
    copyFileSync(sourcePath, copyPath);
    const opened = await openVault(copyPath, passphrase);
    handles.push(opened);
    modify(copyPath, (db) => {
      if (mutation === "missing") db.exec("DELETE FROM encrypted_blobs WHERE chunk_index=1");
      else {
        db.exec(
          "UPDATE " +
            (mutation === "manifest" ? "blob_manifests" : "encrypted_blobs") +
            " SET record=zeroblob(length(record))",
        );
      }
    });
    expect(() => opened.readBlob(blobId), mutation).toThrow("integrity");
    expect(() => opened.verify(), mutation).toThrow("integrity");
    opened.close();
    await expect(openVault(copyPath, passphrase)).rejects.toThrow("integrity");
  }
}, 20000);

test("audio TTL removes expired encrypted files, preserves durable references and resumes cleanup after unlink/snapshot", async () => {
  const { directory, vault, scopeId } = await fixture();
  const content = Buffer.from("SYNTHETIC_PCM_72c9_".repeat(8000));
  const expired = crypto.randomUUID();
  const current = crypto.randomUUID();
  const referenced = crypto.randomUUID();
  const unlinked = crypto.randomUUID();
  const durable = crypto.randomUUID();
  const expiresAt = "2000-01-01T00:00:00.000Z";
  const futureExpiry = "2030-01-01T00:00:00.000Z";

  const now = Date.now();
  const audio = vault.writeBlob(scopeId, current, [content], {
    retentionPolicy: "ephemeral_audio",
    ttlSeconds: 3600,
  });
  if (audio.retentionPolicy !== "ephemeral_audio") throw new Error("ephemeral retention required");
  expect(Date.parse(audio.expiresAt)).toBeGreaterThanOrEqual(now + 3_600_000);
  vault.writeBlob(scopeId, unlinked, [content], {
    retentionPolicy: "ephemeral_audio",
    expiresAt: futureExpiry,
  });
  const durableInfo = vault.writeBlob(scopeId, durable, [content]);
  expect(durableInfo).toHaveProperty("retentionPolicy", "durable");
  expect(durableInfo).not.toHaveProperty("expiresAt");

  const filename = (id: string) => vault.path + "." + vault.vaultId + "." + id + ".audio";
  rmSync(filename(unlinked));
  expect(() => vault.readBlob(unlinked)).toThrow("integrity");
  const local = join(directory, "local");
  const snapshots = join(directory, "snapshots");
  mkdirSync(local);
  mkdirSync(snapshots);
  const receipt = await publishSnapshot(vault, local, snapshots);
  const target = join(directory, "restored.plumavault");
  await restoreSnapshot(receipt.path, passphrase, target);
  const restored = await openVault(target, passphrase);
  handles.push(restored);
  expect(restored.readBlob(durable)).toEqual(content);
  for (const id of [current, unlinked]) expect(() => restored.blobInfo(id)).toThrow("input");

  expect(
    vault.writeBlob(scopeId, expired, [content], {
      retentionPolicy: "ephemeral_audio",
      expiresAt,
    }),
  ).toMatchObject({ retentionPolicy: "ephemeral_audio", expiresAt, chunks: 3 });
  vault.writeBlob(scopeId, referenced, [content], {
    retentionPolicy: "ephemeral_audio",
    expiresAt,
  });
  vault.append(
    {
      ...command(),
      scopeId,
      type: "PatientDocumentArchived.v1",
      payload: { kind: "patientDocument", entityId: referenced },
    },
    { version: 1, reduce: () => ({ value: null, lookups: [] }) },
  );

  expect(vault.readBlob(expired)).toEqual(content);
  expect(() => vault.readAudioRange(expired, 0, 100)).toThrow("input");
  for (const name of readdirSync(directory, { withFileTypes: true })) {
    if (name.isFile()) {
      expect(
        readFileSync(join(directory, name.name)).includes(Buffer.from("SYNTHETIC_PCM_72c9_")),
      ).toBe(false);
    }
  }
  const retiredSidecar = vault.path + "." + crypto.randomUUID() + "." + current + ".audio";
  const otherVaultSidecar =
    join(directory, "another.plumavault.") + crypto.randomUUID() + "." + current + ".audio";
  copyFileSync(filename(current), retiredSidecar);
  copyFileSync(filename(current), otherVaultSidecar);

  expect(
    vault.purgeExpiredBlobs({ now: new Date(Date.parse(expiresAt) - 1) }).purgedBlobIds,
  ).toEqual([]);
  expect(vault.purgeExpiredBlobs({ now: expiresAt })).toEqual({
    purgedBlobIds: [expired],
    reclaimedBytes: content.length,
    skippedDurableCount: 1,
  });
  expect(() => readFileSync(filename(expired))).toThrow();
  expect(() => readFileSync(retiredSidecar)).toThrow();
  expect(readFileSync(otherVaultSidecar)).toEqual(readFileSync(filename(current)));
  expect(() => vault.blobInfo(expired)).toThrow("input");
  expect(() => vault.readAudioRange(expired, 0, 100)).toThrow("input");

  expect(vault.purgeExpiredBlobs({ now: futureExpiry }).purgedBlobIds).toEqual(
    [current, unlinked].toSorted(),
  );
  expect(vault.readBlob(durable)).toEqual(content);
  expect(vault.readBlob(referenced)).toEqual(content);
}, 20000);
