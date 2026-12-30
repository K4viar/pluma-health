import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { newId } from "@pluma/shared/ids";
import { canonicalBytes } from "@pluma/vault-crypto";
import { createVault, openVault, repairProjections } from "../src/index";
import type { ProjectionReducer, Vault } from "../src/index";
import { migrate, verifySchema } from "../src/schema";
import { command, passphrase, reducer, sentinels } from "./helpers";

const owned: string[] = [];
const handles: Vault[] = [];
afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const path of owned.splice(0)) rmSync(path, { recursive: true, force: true });
});
function location() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-health-vault-"));
  owned.push(directory);
  return { directory, path: join(directory, "clinic.plumavault") };
}
async function fixture() {
  const place = location();
  const vault = await createVault(place.path, passphrase);
  handles.push(vault);
  return { ...place, vault };
}
function visited(source: Vault, since?: number) {
  const states: unknown[] = [];
  source.verifyProjectionReplay(reducer, since, (id, previous, current) =>
    states.push([id, previous, current]),
  );
  return states;
}
function digest(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
function scan(directory: string): string[] {
  const leaks: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) leaks.push(...scan(path));
    else {
      const bytes = readFileSync(path);
      for (const sentinel of sentinels) {
        if (
          bytes.includes(Buffer.from(sentinel, "utf8")) ||
          bytes.includes(Buffer.from(sentinel, "utf16le"))
        )
          leaks.push(path);
      }
    }
  }
  return leaks;
}

test("the current layout authenticates its indexes and rejects an unsupported version", () => {
  using db = new Database(":memory:");
  migrate(db);
  db.exec("PRAGMA user_version=9");
  expect(() => verifySchema(db)).toThrow("schema");
  db.exec("PRAGMA user_version=10");
  verifySchema(db);
  db.exec("DROP INDEX lookup_tokens_target");
  expect(() => verifySchema(db)).toThrow("schema");
});

test("SQLite receives ciphertext only; DB, WAL, SHM, opaque actors and verified copies contain no sentinels", async () => {
  const { vault, path, directory } = await fixture();
  const actorId = "local_auth_actor_opaque_7a8vK";
  const result = vault.append(command({ actorId }), reducer);
  expect(vault.readStream(result.streamId)[0]?.content.actorId).toBe(actorId);
  using signedRows = new Database(path, { readonly: true });
  const check = (table: "clinical_facts" | "audit_checkpoints") =>
    signedRows.query<{ record: Uint8Array }, []>(`SELECT record FROM ${table}`).all();
  const signature = vault.verify().checkpoint.signature;
  expect(
    Buffer.from(check("audit_checkpoints").at(-1)!.record.subarray(0, 3309)).equals(
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true);
  for (const { record } of [...check("clinical_facts"), ...check("audit_checkpoints")])
    expect(Buffer.from(record.subarray(3309)).includes(Buffer.from('"signature"'))).toBe(false);

  expect(readFileSync(path + "-wal").includes(Buffer.from(actorId))).toBe(false);
  expect(vault.readProjection(result.streamId)?.value).toEqual({
    patientId: result.scopeId,
    fullName: sentinels[0],
    cpf: sentinels[1],
    note: sentinels[2],
  });
  expect(vault.findExact("cpf/v1", sentinels[1])).toEqual([result.streamId]);
  expect(vault.verify().facts).toBe(1);
  expect(readFileSync(path).subarray(0, 16).toString()).toBe("SQLite format 3\0");
  expect(existsSync(path + "-wal")).toBe(true);
  expect(existsSync(path + "-shm")).toBe(true);
  expect(scan(directory)).toEqual([]);

  const copiesDir = join(directory, "copies");
  mkdirSync(copiesDir);
  const copy = vault.createVerifiedCopy(copiesDir);
  const copyHash = digest(copy.path);
  expect(copyHash).toBe(copy.sha256);
  expect(copy.path.endsWith(".plumavault")).toBe(true);
  const second = vault.createVerifiedCopy(copiesDir);
  expect(copy.path).not.toBe(second.path);
  expect(digest(copy.path)).toBe(copyHash);
  expect(() => vault.createVerifiedCopy(join(copiesDir, "missing", "directory"))).toThrow();
  expect(readdirSync(copiesDir).toSorted()).toEqual(
    [basename(copy.path), basename(second.path)].toSorted(),
  );
  if (process.platform !== "win32") expect(statSync(copy.path).mode & 0o777).toBe(0o600);

  const restored = await openVault(copy.path, passphrase, { readonly: true });
  handles.push(restored);
  expect(restored.readStream(result.streamId)).toEqual(vault.readStream(result.streamId));
  expect(restored.readProjection(result.streamId)).toEqual(vault.readProjection(result.streamId));
  expect(restored.verify().checkpoint).toEqual(vault.verify().checkpoint);
  expect(() =>
    restored.append(
      command({ payload: { fullName: "other", cpf: "other", note: "other" } }),
      reducer,
    ),
  ).toThrow();
  expect(scan(directory)).toEqual([]);
  restored.close();
  vault.close();
  expect(scan(directory)).toEqual([]);
  expect(existsSync(copy.path + "-wal")).toBe(false);
}, 15000);

test("plaintext scanner detects unencrypted DB/journal sentinels and malformed vaults fail closed", async () => {
  const { directory, path } = location();
  using raw = new Database(path);
  raw.exec(
    "PRAGMA journal_mode=DELETE; CREATE TABLE control(value TEXT); INSERT INTO control VALUES (NULL)",
  );
  raw.query("UPDATE control SET value=?").run(sentinels[0]);
  expect(scan(directory)).toContain(path);
  raw.exec("BEGIN IMMEDIATE");
  raw.query("UPDATE control SET value=?").run("replaced");
  expect(existsSync(path + "-journal")).toBe(true);
  expect(scan(directory)).toContain(path + "-journal");
  raw.exec("ROLLBACK");

  const missing = location().path;
  await expect(openVault(missing, passphrase)).rejects.toThrow();
  expect(existsSync(missing)).toBe(false);
  writeFileSync(missing, "not a vault");
  const before = digest(missing);
  await expect(openVault(missing, passphrase)).rejects.toThrow();
  expect(digest(missing)).toBe(before);
});

test("exclusive create, wrong-key open, retries, actor binding, unique claims and rollback are atomic", async () => {
  const { vault, path } = await fixture();
  const input = command();
  const first = vault.append(input, reducer);
  expect(vault.append(input, reducer)).toEqual(first);
  expect(vault.verify().facts).toBe(1);
  expect(() => vault.append({ ...input, actorId: newId() }, reducer)).toThrow();
  expect(() =>
    vault.append({ ...input, payload: { fullName: "changed", cpf: "x", note: "x" } }, reducer),
  ).toThrow();
  expect(() => vault.append(command(), reducer)).toThrow();

  const other = vault.append(
    command({ payload: { fullName: "Other synthetic", cpf: "01234567890", note: "note" } }),
    reducer,
  );
  const beforeRollback = vault.verify();
  expect(() =>
    vault.append(
      command({
        scopeId: other.scopeId,
        streamId: first.streamId,
        expectedHead: first.head,
        type: "PatientDemographicsCorrected.v1",
      }),
      reducer,
    ),
  ).toThrow();
  const rollbackInput = command({
    payload: { fullName: "Rollback synthetic", cpf: "11111111111", note: "note" },
  });
  expect(() =>
    vault.append(rollbackInput, {
      version: 1,
      reduce: () => {
        throw new Error("Deliberate reducer failure");
      },
    }),
  ).toThrow();
  expect(vault.verify()).toEqual(beforeRollback);
  expect(vault.findExact("cpf/v1", "11111111111")).toEqual([]);

  const correction = command({
    scopeId: first.scopeId,
    streamId: first.streamId,
    expectedHead: first.head,
    type: "PatientDemographicsCorrected.v1",
    payload: { fullName: "Corrected synthetic name", cpf: "98765432100", note: sentinels[2] },
  });
  const second = vault.append(correction, reducer);
  expect(second.streamSeq).toBe(2);
  expect(vault.append(correction, reducer)).toEqual(second);
  expect(() => vault.append({ ...correction, requestId: newId() }, reducer)).toThrow();
  expect(vault.findExact("cpf/v1", sentinels[1])).toEqual([]);
  expect(vault.findExact("cpf/v1", "98765432100")).toEqual([first.streamId]);

  vault.close();
  const before = digest(path);
  await expect(createVault(path, passphrase)).rejects.toThrow();
  await expect(openVault(path, "WRONG_RECOVERY_SENTINEL_93847")).rejects.toThrow();
  expect(digest(path)).toBe(before);
  const reopened = await openVault(path, passphrase);
  handles.push(reopened);
  expect(reopened.verify().facts).toBe(3);
  reopened.close();
  expect(() => reopened.findExact("cpf/v1", "98765432100")).toThrow();
  expect(() => reopened.verify()).toThrow();
}, 15000);

test("exact reads preserve binary UUID order and authenticated labels across multiple matches", async () => {
  const { vault } = await fixture();
  const grouped: ProjectionReducer = {
    version: 1,
    reduce(_previous, fact) {
      const id = fact.header.streamId;
      return {
        value: id,
        lookups: [
          { namespace: "group", value: "synthetic shared", unique: false },
          { namespace: "identity", value: id, unique: true },
        ],
      };
    },
  };
  const first = vault.append(command(), grouped);
  const ids = [first.streamId];
  for (const prefix of ["a", "F", "9", "f", "A"]) {
    const streamId = prefix + "0000000-0000-0000-0000-000000000000";
    vault.append(command({ scopeId: first.scopeId, streamId }), grouped);
    ids.push(streamId);
  }
  const sorted = ids.toSorted();
  expect(vault.findExact("group", "synthetic shared")).toEqual(sorted);
  expect(
    vault
      .readProjections("group", "synthetic shared")
      .map(({ streamId, projection }) => [streamId, projection.value]),
  ).toEqual(sorted.map((id) => [id, id]));
  expect(vault.readProjections("group", "not present")).toEqual([]);
});

test("incremental projections match deterministic rebuild; corruption requires explicit repair", async () => {
  const { vault, path } = await fixture();
  const first = vault.append(command(), reducer);
  const firstProjection = vault.readProjection(first.streamId);
  vault.append(
    command({
      scopeId: first.scopeId,
      streamId: first.streamId,
      expectedHead: first.head,
      type: "PatientDemographicsCorrected.v1",
      payload: { fullName: "Corrected", cpf: sentinels[1], note: "updated" },
    }),
    reducer,
  );
  const history = vault.readStream(first.streamId);
  const latest = vault.readProjection(first.streamId);
  const before = canonicalBytes(latest);
  expect(visited(vault)).toEqual([[first.streamId, null, latest]]);
  expect(visited(vault, 0)).toEqual([[first.streamId, null, latest]]);
  expect(visited(vault, 1)).toEqual([[first.streamId, firstProjection, latest]]);
  expect(visited(vault, 2)).toEqual([]);
  expect(() =>
    vault.verifyProjectionReplay({ version: 1, reduce: () => ({ value: null, lookups: [] }) }),
  ).toThrow("projection");
  vault.rebuildProjections(reducer);
  expect(canonicalBytes(vault.readProjection(first.streamId))).toEqual(before);
  expect(vault.readStream(first.streamId)).toEqual(history);
  vault.close();
  {
    using raw = new Database(path);
    raw.exec("UPDATE encrypted_projections SET record=zeroblob(length(record))");
  }
  await expect(openVault(path, passphrase)).rejects.toThrow();
  await repairProjections(path, passphrase, reducer);
  const repaired = await openVault(path, passphrase);
  handles.push(repaired);
  expect(canonicalBytes(repaired.readProjection(first.streamId))).toEqual(before);
  expect(repaired.readStream(first.streamId)).toEqual(history);
  expect(visited(repaired, 1)).toEqual([[first.streamId, firstProjection, latest]]);
  expect(repaired.findExact("cpf/v1", sentinels[1])).toEqual([first.streamId]);
}, 15000);

test("SQLite triggers block mutation, and tampered tables, dropped triggers, missing results and key corruption fail closed", async () => {
  const { vault, path, directory } = await fixture();
  const first = vault.append(command(), reducer);
  vault.close();

  const clone = (name: string) => {
    const copyPath = join(directory, `${name}.plumavault`);
    copyFileSync(path, copyPath);
    return copyPath;
  };

  {
    const guarded = clone("triggers");
    using raw = new Database(guarded);
    expect(() => raw.exec("UPDATE clinical_facts SET stream_seq=999")).toThrow();
    expect(() => raw.exec("DELETE FROM clinical_facts")).toThrow();
    expect(() =>
      raw.exec("INSERT OR REPLACE INTO clinical_facts SELECT * FROM clinical_facts"),
    ).toThrow();
    expect(() =>
      raw
        .query(
          "INSERT INTO clinical_facts(fact_id,stream_id,stream_seq,scope_id,key_id,device_id,device_seq,content_hash,record) SELECT ?,stream_id,stream_seq,scope_id,key_id,device_id,device_seq+1,content_hash,record FROM clinical_facts",
        )
        .run(newId()),
    ).toThrow();
    expect(() =>
      raw
        .query(
          "INSERT INTO clinical_facts(fact_id,stream_id,stream_seq,scope_id,key_id,device_id,device_seq,content_hash,record) SELECT ?,?,1,scope_id,key_id,device_id,device_seq,content_hash,record FROM clinical_facts",
        )
        .run(newId(), newId()),
    ).toThrow();
    expect(() =>
      raw
        .query(
          "INSERT OR REPLACE INTO clinical_facts(global_seq,fact_id,stream_id,stream_seq,scope_id,key_id,device_id,device_seq,content_hash,record) SELECT global_seq,?,?,1,scope_id,key_id,device_id,device_seq+1,content_hash,record FROM clinical_facts",
        )
        .run(newId(), newId()),
    ).toThrow();
    raw.exec("DROP TRIGGER clinical_facts_no_update");
    expect(raw.query("UPDATE clinical_facts SET stream_seq=999").run().changes).toBe(1);
    raw.close();
    await expect(openVault(guarded, passphrase)).rejects.toThrow();
  }

  for (const target of [
    "clinical_facts",
    "key_envelopes",
    "audit_checkpoints",
    "request_results",
    "device_identities",
  ]) {
    const tampered = clone(`tampered-${target}`);
    {
      using raw = new Database(tampered);
      const triggers = raw
        .query<{ name: string; sql: string }, []>(
          "SELECT name,sql FROM sqlite_schema WHERE type='trigger'",
        )
        .all();
      for (const trigger of triggers) raw.exec(`DROP TRIGGER "${trigger.name}"`);
      raw.exec(`UPDATE ${target} SET record=zeroblob(length(record))`);
      for (const trigger of triggers) raw.exec(trigger.sql);
    }
    await expect(openVault(tampered, passphrase)).rejects.toThrow();
    await expect(repairProjections(tampered, passphrase, reducer)).rejects.toThrow();
  }

  {
    const missingResults = clone("missing-results");
    using raw = new Database(missingResults);
    raw.exec("DELETE FROM request_results");
    raw.close();
    await expect(openVault(missingResults, passphrase)).rejects.toThrow();
  }

  {
    const liveCorrupt = clone("live-key-corrupt");
    const opened = await openVault(liveCorrupt, passphrase);
    handles.push(opened);
    using raw = new Database(liveCorrupt);
    raw.exec("UPDATE key_envelopes SET record=zeroblob(length(record))");
    expect(() => opened.readProjection(first.streamId)).toThrow("integrity");
  }
}, 25000);
