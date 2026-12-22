import { UuidString } from "@pluma/contracts/schema";
import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { Schema } from "effect";
import { canonicalBytes, open, parseEnvelope, seal } from "@pluma/vault-crypto";
import type { EncryptedEnvelope } from "@pluma/vault-crypto";
import { decodeCanonical, VaultError } from "./format";

const chunkBytes = 65536;
const maximumBytes = 16 * 1024 * 1024;
const HeaderSchema = Schema.Struct({
  version: Schema.Literal(1),
  vaultId: UuidString,
  snapshotId: UuidString,
  revision: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  envelope: Schema.Unknown,
});
const ManifestSchema = Schema.Struct({
  chunks: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maximumBytes / chunkBytes })),
  bytes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maximumBytes })),
  digest: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
});
export interface SystemSnapshot {
  readonly revision: number;
  readonly snapshotId: string;
  readonly value: unknown;
}

export class SystemStateStore {
  constructor(
    private readonly sqlite: Database,
    private readonly vaultId: string,
    private readonly withKey: <T>(work: (key: Buffer) => T) => T,
  ) {}

  initialize(): void {
    if (this.sqlite.query("SELECT 1 FROM system_manifest").get()) throw new VaultError("integrity");
    this.write(1, {});
  }

  read(): SystemSnapshot {
    try {
      return this.withKey((key) => {
        const rows = this.sqlite
          .query<{ revision: number; record: Uint8Array }, []>(
            "SELECT revision,record FROM system_manifest",
          )
          .all();
        if (rows.length !== 1 || !rows[0]) throw new VaultError("integrity");
        const { envelope: encoded, ...header } = decodeCanonical(HeaderSchema, rows[0].record);
        if (header.vaultId !== this.vaultId || header.revision !== rows[0].revision)
          throw new VaultError("integrity");
        const manifestBytes = this.decrypt(key, encoded, {
          purpose: "system-data/v1",
          kind: "manifest",
          ...header,
        });
        let manifest;
        try {
          manifest = decodeCanonical(ManifestSchema, manifestBytes);
        } finally {
          manifestBytes.fill(0);
        }
        const chunks = this.sqlite
          .query<{ chunk_index: number; record: Uint8Array }, []>(
            "SELECT chunk_index,record FROM system_chunks ORDER BY chunk_index",
          )
          .all();
        if (
          chunks.length !== manifest.chunks ||
          manifest.chunks !== Math.ceil(manifest.bytes / chunkBytes)
        )
          throw new VaultError("integrity");
        const bytes = Buffer.alloc(manifest.bytes);
        try {
          for (const [index, chunk] of chunks.entries()) {
            if (chunk.chunk_index !== index) throw new VaultError("integrity");
            const encodedChunk: unknown = JSON.parse(Buffer.from(chunk.record).toString("utf8"));
            const part = this.decrypt(key, encodedChunk, {
              purpose: "system-data/v1",
              kind: "chunk",
              ...header,
              index,
            });
            try {
              if (part.length !== Math.min(chunkBytes, bytes.length - index * chunkBytes))
                throw new VaultError("integrity");
              part.copy(bytes, index * chunkBytes);
            } finally {
              part.fill(0);
            }
          }
          if (createHash("sha256").update(bytes).digest("base64url") !== manifest.digest)
            throw new VaultError("integrity");
          const value: unknown = JSON.parse(bytes.toString("utf8"));
          const canonical = canonicalBytes(value, maximumBytes);
          try {
            if (!canonical.equals(bytes)) throw new VaultError("integrity");
          } finally {
            canonical.fill(0);
          }
          return { revision: header.revision, snapshotId: header.snapshotId, value };
        } finally {
          bytes.fill(0);
        }
      });
    } catch {
      throw new VaultError("integrity");
    }
  }

  // Cheap manifest identity (revision + snapshot id) without decrypting
  // chunks; the header itself is authenticated by the manifest envelope
  // AAD on every full read, and callers pair this with data_version.
  identity(): { revision: number; snapshotId: string } {
    try {
      const rows = this.sqlite
        .query<{ revision: number; record: Uint8Array }, []>(
          "SELECT revision,record FROM system_manifest",
        )
        .all();
      if (rows.length !== 1 || !rows[0]) throw new VaultError("integrity");
      const { envelope: _envelope, ...header } = decodeCanonical(HeaderSchema, rows[0].record);
      if (header.vaultId !== this.vaultId || header.revision !== rows[0].revision)
        throw new VaultError("integrity");
      return { revision: header.revision, snapshotId: header.snapshotId };
    } catch {
      throw new VaultError("integrity");
    }
  }

  replace(expectedRevision: number, value: unknown): number {
    const current = this.read();
    if (current.revision !== expectedRevision) throw new VaultError("conflict");
    if (!Number.isSafeInteger(expectedRevision + 1)) throw new VaultError("input");
    this.write(expectedRevision + 1, value);
    return expectedRevision + 1;
  }

  private write(revision: number, value: unknown): void {
    const bytes = canonicalBytes(value, maximumBytes);
    try {
      this.withKey((key) => {
        const header = { version: 1, vaultId: this.vaultId, snapshotId: randomUUID(), revision };
        const manifest = {
          chunks: Math.ceil(bytes.length / chunkBytes),
          bytes: bytes.length,
          digest: createHash("sha256").update(bytes).digest("base64url"),
        };
        this.sqlite.exec("DELETE FROM system_chunks");
        for (let index = 0; index < manifest.chunks; index++) {
          const envelope = this.encrypt(
            key,
            bytes.subarray(index * chunkBytes, (index + 1) * chunkBytes),
            { purpose: "system-data/v1", kind: "chunk", ...header, index },
          );
          this.sqlite
            .query("INSERT INTO system_chunks(chunk_index,record) VALUES (?,?)")
            .run(index, canonicalBytes(envelope));
        }
        const manifestBytes = canonicalBytes(manifest);
        let envelope: EncryptedEnvelope;
        try {
          envelope = this.encrypt(key, manifestBytes, {
            purpose: "system-data/v1",
            kind: "manifest",
            ...header,
          });
        } finally {
          manifestBytes.fill(0);
        }
        this.sqlite
          .query(
            "INSERT INTO system_manifest(id,revision,record) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,record=excluded.record",
          )
          .run(revision, canonicalBytes({ ...header, envelope }));
      });
    } finally {
      bytes.fill(0);
    }
  }

  private encrypt(key: Buffer, bytes: Uint8Array, context: unknown): EncryptedEnvelope {
    const envelope = seal(key, bytes, context);
    this.sqlite
      .query("INSERT INTO nonce_registry(key_id,purpose,nonce) VALUES (?,'system-data/v1',?)")
      .run(this.vaultId, Buffer.from(envelope.nonce, "base64url"));
    return envelope;
  }

  private decrypt(key: Buffer, encoded: unknown, context: unknown): Buffer {
    const envelope = parseEnvelope(encoded);
    if (
      envelope.keyVersion !== 1 ||
      !this.sqlite
        .query(
          "SELECT 1 FROM nonce_registry WHERE key_id=? AND purpose='system-data/v1' AND nonce=?",
        )
        .get(this.vaultId, Buffer.from(envelope.nonce, "base64url"))
    )
      throw new VaultError("integrity");
    return open(key, envelope, context);
  }
}
