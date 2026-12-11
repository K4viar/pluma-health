import { UuidString } from "@pluma/contracts/schema";
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { Schema } from "effect";
import { canonicalBytes, signBytes, verifyBytes } from "@pluma/vault-crypto";
import { DeviceSignature, VaultError, decodeSignedRecord, encodeSignedRecord } from "./format";
import type { SignedCheckpoint } from "./format";
import { verifySchema } from "./schema";

const Hash = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const ManifestSchema = Schema.Struct({
  version: Schema.Literal(2),
  vaultId: UuidString,
  signerDeviceId: UuidString,
  throughGlobalSeq: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  ),
  merkleRoot: Hash,
  contentHash: Hash,
  signature: DeviceSignature,
});
export type SnapshotManifest = (typeof ManifestSchema)["Type"];
function signedBytes(body: Omit<SnapshotManifest, "signature">): Buffer {
  return canonicalBytes({ purpose: "snapshot-manifest/v2", ...body });
}
function contentHash(sqlite: Database): string {
  verifySchema(sqlite);
  const hash = createHash("sha256").update("plumavault-snapshot-content/v1");
  const tables = sqlite
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name<>'snapshot_manifest' ORDER BY name",
    )
    .all();
  for (const { name } of tables) {
    if (!/^[a-z_]+$/u.test(name)) throw new VaultError("schema");
    const info = sqlite
      .query<{ name: string; pk: number }, []>(`PRAGMA table_info("${name}")`)
      .all();
    const columns = info.map((column) => column.name).toSorted();
    const primary = info
      .filter((column) => column.pk > 0)
      .toSorted((a, b) => a.pk - b.pk)
      .map((column) => column.name);
    if (!columns.length || columns.some((column) => !/^[a-z_]+$/u.test(column)))
      throw new VaultError("schema");
    const names = columns.map((column) => '"' + column + '"').join(",");
    const order = (primary.length ? primary : columns)
      .map((column) => '"' + column + '"')
      .join(",");
    hash.update(canonicalBytes({ table: name, columns }));
    for (const row of sqlite
      .query<Record<string, string | number | Uint8Array | null>, []>(
        `SELECT ${names} FROM "${name}" ORDER BY ${order}`,
      )
      .iterate()) {
      hash.update("row:");
      for (const column of columns) {
        const value = row[column];
        const bytes = value instanceof Uint8Array ? value : canonicalBytes(value);
        hash
          .update((value instanceof Uint8Array ? "b" : "j") + bytes.byteLength + ":")
          .update(bytes);
      }
    }
    hash.update("end:");
  }
  return hash.digest("base64url");
}
export function sealSnapshotManifest(
  sqlite: Database,
  checkpoint: SignedCheckpoint,
  privateKey: string,
  signerDeviceId: string = checkpoint.signerDeviceId,
): SnapshotManifest {
  const body = {
    version: 2 as const,
    vaultId: checkpoint.vaultId,
    signerDeviceId,
    throughGlobalSeq: checkpoint.throughGlobalSeq,
    merkleRoot: checkpoint.merkleRoot,
    contentHash: contentHash(sqlite),
  };
  const manifest = { ...body, signature: signBytes(privateKey, signedBytes(body)) };
  sqlite
    .query(
      "INSERT INTO snapshot_manifest(id,record) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record",
    )
    .run(encodeSignedRecord(manifest));
  return manifest;
}
export function verifySnapshotManifest(
  sqlite: Database,
  checkpoint: SignedCheckpoint,
  publicKey: string,
  required = false,
  expectedSignerDeviceId: string = checkpoint.signerDeviceId,
): SnapshotManifest | null {
  const row = sqlite
    .query<{ record: Uint8Array }, []>("SELECT record FROM snapshot_manifest WHERE id=1")
    .get();
  if (!row) {
    if (required) throw new VaultError("integrity");
    return null;
  }
  const { signature, ...body } = decodeSignedRecord(ManifestSchema, row.record);
  if (
    body.vaultId !== checkpoint.vaultId ||
    body.signerDeviceId !== expectedSignerDeviceId ||
    body.throughGlobalSeq !== checkpoint.throughGlobalSeq ||
    body.merkleRoot !== checkpoint.merkleRoot ||
    !verifyBytes(publicKey, signedBytes(body), signature) ||
    body.contentHash !== contentHash(sqlite)
  )
    throw new VaultError("integrity");
  return { ...body, signature };
}
