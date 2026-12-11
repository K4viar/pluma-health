import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  blob,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { canonicalBytes } from "@pluma/vault-crypto";
import { VaultError } from "./format";
import { createImageProof } from "./image-proof";

export const metadata = sqliteTable("vault_metadata", {
  key: text("key").primaryKey(),
  record: blob("record", { mode: "buffer" }).notNull(),
});
export const keys = sqliteTable(
  "key_envelopes",
  {
    keyId: text("key_id").primaryKey(),
    scopeId: text("scope_id").notNull(),
    keyVersion: integer("key_version").notNull(),
    record: blob("record", { mode: "buffer" }).notNull(),
  },
  (table) => [uniqueIndex("key_scope_version").on(table.scopeId, table.keyVersion)],
);
export const devices = sqliteTable("device_identities", {
  deviceId: text("device_id").primaryKey(),
  record: blob("record", { mode: "buffer" }).notNull(),
});
export const facts = sqliteTable(
  "clinical_facts",
  {
    globalSeq: integer("global_seq").primaryKey({ autoIncrement: true }),
    factId: text("fact_id").notNull().unique(),
    streamId: text("stream_id").notNull(),
    streamSeq: integer("stream_seq").notNull(),
    scopeId: text("scope_id").notNull(),
    keyId: text("key_id")
      .notNull()
      .references(() => keys.keyId),
    deviceId: text("device_id")
      .notNull()
      .references(() => devices.deviceId),
    deviceSeq: integer("device_seq").notNull(),
    contentHash: text("content_hash").notNull(),
    record: blob("record", { mode: "buffer" }).notNull(),
  },
  (table) => [
    uniqueIndex("fact_stream_sequence").on(table.streamId, table.streamSeq, table.deviceId),
    uniqueIndex("fact_device_sequence").on(table.deviceId, table.deviceSeq),
  ],
);
export const projections = sqliteTable("encrypted_projections", {
  streamId: text("stream_id").primaryKey(),
  scopeId: text("scope_id").notNull(),
  keyId: text("key_id")
    .notNull()
    .references(() => keys.keyId),
  throughFactHash: text("through_fact_hash").notNull(),
  reducerVersion: integer("reducer_version").notNull(),
  record: blob("record", { mode: "buffer" }).notNull(),
});
export const tokens = sqliteTable(
  "lookup_tokens",
  {
    namespace: blob("namespace", { mode: "buffer" }).notNull(),
    token: blob("token", { mode: "buffer" }).notNull(),
    scopeId: text("scope_id").notNull(),
    targetId: text("target_id")
      .notNull()
      .references(() => projections.streamId, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.namespace, table.token, table.targetId] }),
    index("lookup_tokens_target").on(table.targetId),
  ],
);
export const claims = sqliteTable(
  "lookup_claims",
  {
    namespace: blob("namespace", { mode: "buffer" }).notNull(),
    token: blob("token", { mode: "buffer" }).notNull(),
    targetId: text("target_id")
      .notNull()
      .references(() => projections.streamId, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.namespace, table.token] }),
    index("lookup_claims_target").on(table.targetId),
  ],
);
export const requests = sqliteTable("request_results", {
  requestToken: blob("request_token", { mode: "buffer" }).primaryKey(),
  factId: text("fact_id")
    .notNull()
    .unique()
    .references(() => facts.factId),
  record: blob("record", { mode: "buffer" }).notNull(),
});
export const checkpoints = sqliteTable(
  "audit_checkpoints",
  {
    checkpointId: text("checkpoint_id").primaryKey(),
    throughGlobalSeq: integer("through_global_seq").notNull(),
    record: blob("record", { mode: "buffer" }).notNull(),
  },
  (table) => [index("checkpoint_through_seq").on(table.throughGlobalSeq)],
);
export const nonces = sqliteTable(
  "nonce_registry",
  {
    keyId: text("key_id").notNull(),
    purpose: text("purpose").notNull(),
    nonce: blob("nonce", { mode: "buffer" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.keyId, table.purpose, table.nonce] })],
);

const statements = [
  "CREATE TABLE vault_metadata (key TEXT PRIMARY KEY NOT NULL, record BLOB NOT NULL) STRICT",
  "CREATE TABLE system_manifest (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL CHECK(revision>0 AND revision<=9007199254740991), record BLOB NOT NULL CHECK(length(record)<=16384)) STRICT",
  "CREATE TABLE system_chunks (chunk_index INTEGER PRIMARY KEY CHECK(chunk_index>=0 AND chunk_index<256), record BLOB NOT NULL CHECK(length(record)<=131072)) STRICT",
  "CREATE TABLE key_envelopes (key_id TEXT PRIMARY KEY NOT NULL, scope_id TEXT NOT NULL, key_version INTEGER NOT NULL CHECK(key_version>0), record BLOB NOT NULL) STRICT",
  "CREATE UNIQUE INDEX key_scope_version ON key_envelopes(scope_id,key_version)",
  "CREATE TABLE device_identities (device_id TEXT PRIMARY KEY NOT NULL, record BLOB NOT NULL) STRICT",
  "CREATE TABLE clinical_facts (global_seq INTEGER PRIMARY KEY AUTOINCREMENT, fact_id TEXT NOT NULL UNIQUE, stream_id TEXT NOT NULL, stream_seq INTEGER NOT NULL CHECK(stream_seq>0), scope_id TEXT NOT NULL, key_id TEXT NOT NULL REFERENCES key_envelopes(key_id), device_id TEXT NOT NULL REFERENCES device_identities(device_id), device_seq INTEGER NOT NULL CHECK(device_seq>0), content_hash TEXT NOT NULL, record BLOB NOT NULL) STRICT",
  "CREATE UNIQUE INDEX fact_stream_sequence ON clinical_facts(stream_id,stream_seq,device_id)",
  "CREATE UNIQUE INDEX fact_device_sequence ON clinical_facts(device_id,device_seq)",
  "CREATE TABLE encrypted_projections (stream_id TEXT PRIMARY KEY NOT NULL, scope_id TEXT NOT NULL, key_id TEXT NOT NULL REFERENCES key_envelopes(key_id), through_fact_hash TEXT NOT NULL, reducer_version INTEGER NOT NULL CHECK(reducer_version>0), record BLOB NOT NULL) STRICT",
  "CREATE TABLE lookup_tokens (namespace BLOB NOT NULL, token BLOB NOT NULL, scope_id TEXT NOT NULL, target_id TEXT NOT NULL REFERENCES encrypted_projections(stream_id) ON DELETE CASCADE, PRIMARY KEY(namespace,token,target_id)) STRICT",
  "CREATE TABLE lookup_claims (namespace BLOB NOT NULL, token BLOB NOT NULL, target_id TEXT NOT NULL REFERENCES encrypted_projections(stream_id) ON DELETE CASCADE, PRIMARY KEY(namespace,token)) STRICT",
  "CREATE TABLE request_results (request_token BLOB PRIMARY KEY NOT NULL, fact_id TEXT NOT NULL UNIQUE REFERENCES clinical_facts(fact_id), record BLOB NOT NULL) STRICT",
  "CREATE TABLE audit_checkpoints (checkpoint_id TEXT PRIMARY KEY NOT NULL, through_global_seq INTEGER NOT NULL CHECK(through_global_seq>=0), record BLOB NOT NULL) STRICT",
  "CREATE TABLE nonce_registry (key_id TEXT NOT NULL, purpose TEXT NOT NULL, nonce BLOB NOT NULL CHECK(length(nonce)=12), PRIMARY KEY(key_id,purpose,nonce)) STRICT",
  "CREATE TABLE encrypted_blobs (blob_id TEXT NOT NULL, chunk_index INTEGER NOT NULL CHECK(chunk_index>=0), key_id TEXT NOT NULL REFERENCES key_envelopes(key_id), content_hash TEXT NOT NULL, record BLOB NOT NULL, PRIMARY KEY(blob_id,chunk_index)) STRICT",
  "CREATE TRIGGER clinical_facts_no_update BEFORE UPDATE ON clinical_facts BEGIN SELECT RAISE(ABORT,'Immutable clinical fact'); END",
  "CREATE TRIGGER clinical_facts_no_delete BEFORE DELETE ON clinical_facts BEGIN SELECT RAISE(ABORT,'Immutable clinical fact'); END",
  "CREATE TRIGGER clinical_facts_no_replace BEFORE INSERT ON clinical_facts WHEN EXISTS(SELECT 1 FROM clinical_facts WHERE global_seq=NEW.global_seq OR fact_id=NEW.fact_id OR (stream_id=NEW.stream_id AND stream_seq=NEW.stream_seq AND device_id=NEW.device_id) OR content_hash=NEW.content_hash OR (device_id=NEW.device_id AND device_seq=NEW.device_seq)) BEGIN SELECT RAISE(ABORT,'Immutable clinical fact'); END",
  "CREATE TRIGGER clinical_facts_scope BEFORE INSERT ON clinical_facts WHEN EXISTS(SELECT 1 FROM clinical_facts WHERE stream_id=NEW.stream_id AND scope_id<>NEW.scope_id) BEGIN SELECT RAISE(ABORT,'Stream scope mismatch'); END",
  "CREATE TRIGGER audit_checkpoints_no_update BEFORE UPDATE ON audit_checkpoints BEGIN SELECT RAISE(ABORT,'Immutable checkpoint'); END",
  "CREATE TRIGGER audit_checkpoints_no_delete BEFORE DELETE ON audit_checkpoints BEGIN SELECT RAISE(ABORT,'Immutable checkpoint'); END",
  "CREATE TRIGGER audit_checkpoints_no_replace BEFORE INSERT ON audit_checkpoints WHEN EXISTS(SELECT 1 FROM audit_checkpoints WHERE checkpoint_id=NEW.checkpoint_id) BEGIN SELECT RAISE(ABORT,'Immutable checkpoint'); END",
];

const ephemeralStatements = [
  "CREATE TABLE ephemeral_blob_manifests (blob_id TEXT PRIMARY KEY NOT NULL, key_id TEXT NOT NULL REFERENCES key_envelopes(key_id), scope_id TEXT NOT NULL, record BLOB NOT NULL CHECK(length(record)<=4096)) STRICT",
  "CREATE TRIGGER ephemeral_blob_manifests_no_update BEFORE UPDATE ON ephemeral_blob_manifests BEGIN SELECT RAISE(ABORT,'Immutable encrypted blob manifest'); END",
  "CREATE TRIGGER ephemeral_blob_manifests_no_replace BEFORE INSERT ON ephemeral_blob_manifests WHEN EXISTS(SELECT 1 FROM ephemeral_blob_manifests WHERE blob_id=NEW.blob_id) BEGIN SELECT RAISE(ABORT,'Immutable encrypted blob manifest'); END",
];

let expectedFingerprint: string | undefined;

export function migrate(sqlite: Database): void {
  for (const statement of statements) sqlite.exec(statement);
  sqlite.exec(
    "CREATE TABLE snapshot_manifest (id INTEGER PRIMARY KEY CHECK(id=1), record BLOB NOT NULL CHECK(length(record)<=8192)) STRICT",
  );
  for (const statement of ephemeralStatements) sqlite.exec(statement);
  sqlite.exec("CREATE UNIQUE INDEX fact_content_hash ON clinical_facts(content_hash)");
  sqlite.exec(
    "CREATE TABLE local_credentials (device_id TEXT NOT NULL REFERENCES device_identities(device_id), token BLOB NOT NULL CHECK(length(token)=32), record BLOB NOT NULL CHECK(length(record)<=4096), PRIMARY KEY(device_id,token)) STRICT",
  );
  sqlite.exec("CREATE INDEX checkpoint_through_seq ON audit_checkpoints(through_global_seq)");
  sqlite.exec("CREATE INDEX lookup_tokens_target ON lookup_tokens(target_id)");
  sqlite.exec("CREATE INDEX lookup_claims_target ON lookup_claims(target_id)");
  createImageProof(sqlite);
  sqlite.exec("PRAGMA user_version=10");
  sqlite.exec(
    "CREATE TABLE blob_manifests (blob_id TEXT PRIMARY KEY NOT NULL, key_id TEXT NOT NULL REFERENCES key_envelopes(key_id), scope_id TEXT NOT NULL, record BLOB NOT NULL CHECK(length(record)<=4096)) STRICT",
  );
  for (const table of ["encrypted_blobs", "blob_manifests"]) {
    sqlite.exec(
      `CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'Immutable encrypted blob'); END`,
    );
    sqlite.exec(
      `CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'Immutable encrypted blob'); END`,
    );
    sqlite.exec(
      `CREATE TRIGGER ${table}_no_replace BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE blob_id=NEW.blob_id${table === "encrypted_blobs" ? " AND chunk_index=NEW.chunk_index" : ""}) BEGIN SELECT RAISE(ABORT,'Immutable encrypted blob'); END`,
    );
  }
}

function schemaFingerprint(sqlite: Database): string {
  const definitions = sqlite
    .query<{ sql: string }, []>(
      "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.sql);
  return createHash("sha256").update(canonicalBytes(definitions)).digest("base64url");
}

export function verifySchema(sqlite: Database): string {
  if (schemaVersion(sqlite) !== 10) throw new VaultError("schema");
  if (!expectedFingerprint) {
    using reference = new Database(":memory:", { strict: true });
    migrate(reference);
    expectedFingerprint = schemaFingerprint(reference);
  }
  const actual = schemaFingerprint(sqlite);
  if (actual !== expectedFingerprint) throw new VaultError("schema");
  return actual;
}

function schemaVersion(sqlite: Database): number | undefined {
  return sqlite.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
}

export function configure(sqlite: Database, readonly: boolean): void {
  sqlite.exec(
    "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=5000; PRAGMA recursive_triggers=ON",
  );
  if (!readonly) sqlite.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
}
