import type { Database } from "bun:sqlite";
import { canonicalBytes, parseEnvelope } from "@pluma/vault-crypto";
import type { EncryptedEnvelope } from "@pluma/vault-crypto";
import { Schema } from "effect";
import { UuidString } from "@pluma/contracts/schema";
import { VaultError, decodeCanonical } from "./format";
import type { DecodedFact } from "./format";
import type { DeltaBlob } from "./delta-format";

const ManifestHeader = Schema.Struct({
  blobId: UuidString,
  vaultId: UuidString,
  keyId: UuidString,
  scopeId: UuidString,
  keyVersion: Schema.Int,
  version: Schema.Literal(1),
  envelope: Schema.Unknown,
});
const ChunkHeader = Schema.Struct({ ...ManifestHeader.fields, index: Schema.Int });

export function assertPortableFact({ type, payload }: DecodedFact["content"]) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
  if (
    type.startsWith("PairingToken") &&
    payload.data &&
    typeof payload.data === "object" &&
    "tokenHash" in payload.data
  )
    throw new VaultError("integrity");
  const entity = payload.entity;
  if (!entity || typeof entity !== "object" || Array.isArray(entity)) return;
  if (
    (type.startsWith("ApiKey") && "tokenHash" in entity) ||
    (type === "ClinicianAiSettingsUpdated.v1" &&
      Object.values(entity).some(
        (provider) => provider && typeof provider === "object" && "apiKey" in provider,
      )) ||
    (type.startsWith("McpServer") && entity.authHeaderSecret !== null)
  )
    throw new VaultError("integrity");
}

// The only fact types that can reference a durable blob. Keep this list
// exhaustive: durableBlobReferences filters by these type tokens before
// decrypting, and delta transfer relies on factBlob finding every
// reference. A new blob-referencing type must be added here.
export const blobReferencingFactTypes = [
  "PatientDocumentArchived.v1",
  "PatientDocumentHistoricalImported.v1",
  "AssistantThreadTurnAppended.v1",
  "AssistantThreadUpdated.v1",
  "AssistantThreadTrashed.v1",
  "AssistantThreadRestored.v1",
  "ConsultationCompleted.v1",
  "ConsultationReopened.v1",
  "ConsultationRestored.v1",
  "ConsultationStarted.v1",
  "ConsultationTrashed.v1",
  "ConsultationUpdated.v1",
] as const;

export function factBlob(fact: DecodedFact): string | undefined {
  const { type, payload } = fact.content;
  if (!payload || typeof payload !== "object") return undefined;
  if (
    (type === "PatientDocumentArchived.v1" || type === "PatientDocumentHistoricalImported.v1") &&
    "entityId" in payload &&
    typeof payload.entityId === "string"
  )
    return payload.entityId;
  if (!(blobReferencingFactTypes as readonly string[]).includes(type) || !("entity" in payload))
    return undefined;
  const entity = payload.entity;
  if (type.startsWith("AssistantThread")) {
    if (!entity || typeof entity !== "object" || !("history" in entity)) {
      if (type === "AssistantThreadTurnAppended.v1") throw new VaultError("integrity");
      return undefined; // Historical inline conversation.
    }
    const head = entity.history;
    if (!head || typeof head !== "object" || !("blobId" in head) || typeof head.blobId !== "string")
      throw new VaultError("integrity");
    return head.blobId;
  }
  if (
    entity &&
    typeof entity === "object" &&
    "yjsSnapshotBlobId" in entity &&
    typeof entity.yjsSnapshotBlobId === "string"
  )
    return entity.yjsSnapshotBlobId;
  return undefined;
}

export function readDurableBlob(sqlite: Database, id: string): DeltaBlob | undefined {
  const manifest = sqlite
    .query<{ record: Uint8Array }, [string]>("SELECT record FROM blob_manifests WHERE blob_id=?")
    .get(id);
  if (!manifest) return undefined;
  const chunks = sqlite
    .query<{ contentHash: string; record: Uint8Array }, [string]>(
      "SELECT content_hash AS contentHash,record FROM encrypted_blobs WHERE blob_id=? ORDER BY chunk_index",
    )
    .all(id);
  return {
    id,
    manifest: Buffer.from(manifest.record).toString("utf8"),
    chunks: chunks.map(({ contentHash, record }) => ({
      contentHash,
      record: Buffer.from(record).toString("utf8"),
    })),
  };
}

export function insertDurableBlob(
  sqlite: Database,
  blob: DeltaBlob,
  registerNonce: (keyId: string, purpose: string, envelope: EncryptedEnvelope) => void,
) {
  const known = readDurableBlob(sqlite, blob.id);
  if (known) {
    const same =
      known.manifest === blob.manifest &&
      known.chunks.length === blob.chunks.length &&
      known.chunks.every(
        (chunk, index) =>
          chunk.contentHash === blob.chunks[index]?.contentHash &&
          chunk.record === blob.chunks[index]?.record,
      );
    if (!same) throw new VaultError("integrity");
    return;
  }
  const bytes = Buffer.from(blob.manifest);
  const manifest = decodeCanonical(ManifestHeader, bytes);
  if (manifest.blobId !== blob.id) throw new VaultError("integrity");
  registerNonce(manifest.keyId, "blob-manifest/v1", parseEnvelope(manifest.envelope));
  sqlite
    .query("INSERT INTO blob_manifests(blob_id,key_id,scope_id,record) VALUES (?,?,?,?)")
    .run(blob.id, manifest.keyId, manifest.scopeId, bytes);
  const insert = sqlite.query(
    "INSERT INTO encrypted_blobs(blob_id,chunk_index,key_id,content_hash,record) VALUES (?,?,?,?,?)",
  );
  for (const [index, chunk] of blob.chunks.entries()) {
    const record = Buffer.from(chunk.record);
    const decoded = decodeCanonical(ChunkHeader, record);
    if (decoded.index !== index || decoded.keyId !== manifest.keyId)
      throw new VaultError("integrity");
    registerNonce(manifest.keyId, "blob/v1", parseEnvelope(decoded.envelope));
    insert.run(blob.id, index, manifest.keyId, chunk.contentHash, record);
  }
}

export function assertDeltaList(actual: unknown, expected: unknown) {
  if (!canonicalBytes(actual).equals(canonicalBytes(expected))) throw new VaultError("integrity");
}
