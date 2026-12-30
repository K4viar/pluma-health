import { UuidString } from "@pluma/contracts/schema";
import {
  AudioSeekIndex,
  chunkBytes,
  Header,
  Hash,
  EncodedChunk,
  openChunk,
  openAudioFile,
  readFileRecord,
  type BlobHeader,
  type WithKey,
  type RequireNonce,
} from "./blob-chunks";
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, openSync, readdirSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Schema } from "effect";
import { canonicalBytes, seal, open, hashEnvelope, parseEnvelope } from "@pluma/vault-crypto";
import type { EncryptedEnvelope } from "@pluma/vault-crypto";
import { decodeCanonical, VaultError } from "./format";
const maximumBytes = 1024 * 1024 * 1024;
const EncodedManifest = Schema.Struct({ ...Header.fields, envelope: Schema.Unknown });
const Expiration = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u),
  Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
);
const Ttl = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
type DurableRetention = { readonly retentionPolicy: "durable" };
const EphemeralRetention = Schema.Struct({
  retentionPolicy: Schema.Literal("ephemeral_audio"),
  ttlSeconds: Schema.optional(Ttl),
  expiresAt: Expiration,
});
const ManifestFields = {
  bytes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maximumBytes })),
  chunks: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maximumBytes / chunkBytes })),
  digest: Hash,
};
const DurableManifest = Schema.Struct(ManifestFields);
const EphemeralManifest = Schema.Struct({
  ...ManifestFields,
  ...EphemeralRetention.fields,
  seekDigest: Schema.optionalKey(Hash),
});
type Manifest = (typeof DurableManifest)["Type"] &
  (DurableRetention | (typeof EphemeralRetention)["Type"]);
export type BlobWriteOptions =
  | {
      readonly retentionPolicy?: "durable";
      readonly ttlSeconds?: never;
      readonly expiresAt?: never;
    }
  | ({ readonly retentionPolicy: "ephemeral_audio" } & (
      | { readonly ttlSeconds: number; readonly expiresAt?: string }
      | { readonly ttlSeconds?: number; readonly expiresAt: string }
    ));
export interface BlobPurgeOptions {
  readonly now?: Date | string;
}
export interface BlobPurgeReport {
  readonly purgedBlobIds: readonly string[];
  readonly reclaimedBytes: number;
  readonly skippedDurableCount: number;
}
type BlobRow = { key_id: string; scope_id: string; record: Uint8Array };
const metadataTable = (ephemeral: boolean) =>
  ephemeral ? "ephemeral_blob_manifests" : "blob_manifests";

export type BlobInfo = Manifest & { readonly blobId: string; readonly scopeId: string };

function retentionForWrite(
  input: BlobWriteOptions,
): DurableRetention | (typeof EphemeralRetention)["Type"] {
  if (input.retentionPolicy === "ephemeral_audio") {
    try {
      const ttl = input.ttlSeconds;
      if (ttl !== undefined) Schema.decodeUnknownSync(Ttl)(ttl);
      const expiresAt = input.expiresAt ?? new Date(Date.now() + (ttl ?? NaN) * 1000).toISOString();
      return Schema.decodeUnknownSync(EphemeralRetention, { onExcessProperty: "error" })({
        ...input,
        expiresAt,
      });
    } catch {
      throw new VaultError("input");
    }
  }
  if (input.retentionPolicy !== undefined && input.retentionPolicy !== "durable")
    throw new VaultError("input");
  if (input.ttlSeconds !== undefined || input.expiresAt !== undefined)
    throw new VaultError("input");
  return { retentionPolicy: "durable" };
}
export class BlobStore {
  private readonly audioIndices = new Map<string, AudioSeekIndex>();
  constructor(
    private readonly sqlite: Database,
    private readonly vaultId: string,
    private readonly vaultPath: string,
    private readonly withKey: WithKey,
    private readonly registerNonce: (
      keyId: string,
      purpose: string,
      envelope: EncryptedEnvelope,
    ) => void,
    private readonly requireNonce: RequireNonce,
    private readonly compressionLevel: (plaintextBytes: number) => number,
  ) {}

  private cacheAudioIndex(blobId: string, index: AudioSeekIndex) {
    this.audioIndices.delete(blobId);
    if (this.audioIndices.size >= 8)
      this.audioIndices.delete(this.audioIndices.keys().next().value!);
    this.audioIndices.set(blobId, index);
  }
  write(
    headerInput: Omit<BlobHeader, "vaultId" | "version">,
    source: Iterable<Uint8Array>,
    options: BlobWriteOptions = {},
  ): BlobInfo {
    const header = Schema.decodeUnknownSync(Header)({
      ...headerInput,
      vaultId: this.vaultId,
      version: 1,
    });
    if (this.manifestRow(header.blobId, false) || this.manifestRow(header.blobId, true))
      throw new VaultError("conflict");
    const retention = retentionForWrite(options);
    const ephemeral = retention.retentionPolicy === "ephemeral_audio";
    const seek = new AudioSeekIndex(header.scopeId);
    const path = this.audioPath(header.blobId);
    let fd: number | undefined;
    let complete = false;
    const buffer = Buffer.alloc(chunkBytes),
      hash = createHash("sha256");
    let bytes = 0,
      chunks = 0,
      used = 0;
    const persist = () =>
      this.withKey(header, "blob/v1", (key) => {
        const index = chunks++;
        const context = { purpose: "blob/v1", ...header, index };
        const envelope = seal(
          key,
          buffer.subarray(0, used),
          context,
          header.keyVersion,
          this.compressionLevel(used),
        );
        this.registerNonce(header.keyId, "blob/v1", envelope);
        const contentHash = hashEnvelope(context, envelope).toString("base64url");
        if (fd !== undefined) {
          const record = canonicalBytes({ contentHash, chunk: { ...header, index, envelope } });
          const frame = Buffer.alloc(4 + record.length);
          frame.writeUInt32BE(record.length);
          frame.set(record, 4);
          if (writeSync(fd, frame) !== frame.length) throw new VaultError("integrity");
          seek.add(contentHash, frame.length);
        } else {
          this.sqlite
            .query(
              "INSERT INTO encrypted_blobs(blob_id,chunk_index,key_id,content_hash,record) VALUES (?,?,?,?,?)",
            )
            .run(
              header.blobId,
              index,
              header.keyId,
              contentHash,
              canonicalBytes({ ...header, index, envelope }),
            );
        }
        used = 0;
      });
    try {
      if (ephemeral) fd = openSync(path, "wx", 0o600);
      for (const value of source) {
        if (!(value instanceof Uint8Array)) throw new VaultError("input");
        bytes += value.byteLength;
        if (bytes > maximumBytes) throw new VaultError("input");
        hash.update(value);
        let offset = 0;
        while (offset < value.byteLength) {
          const count = Math.min(chunkBytes - used, value.byteLength - offset);
          buffer.set(value.subarray(offset, offset + count), used);
          used += count;
          offset += count;
          if (used === chunkBytes) persist();
        }
      }
      if (!bytes) throw new VaultError("input");
      if (used) persist();
      if (this.manifestRow(header.blobId, !ephemeral)) throw new VaultError("conflict");
      const manifest = { bytes, chunks, digest: hash.digest("base64url") };
      const stored =
        fd === undefined
          ? manifest
          : { ...manifest, ...retention, seekDigest: seek.writeFooter(fd) };
      this.withKey(header, "blob-manifest/v1", (key) => {
        const plaintext = canonicalBytes(stored);
        try {
          const envelope = seal(
            key,
            plaintext,
            { purpose: "blob-manifest/v1", ...header },
            header.keyVersion,
          );
          this.registerNonce(header.keyId, "blob-manifest/v1", envelope);
          this.sqlite
            .query(
              `INSERT INTO ${metadataTable(ephemeral)}(blob_id,key_id,scope_id,record) VALUES (?,?,?,?)`,
            )
            .run(
              header.blobId,
              header.keyId,
              header.scopeId,
              canonicalBytes({ ...header, envelope }),
            );
        } finally {
          plaintext.fill(0);
        }
      });
      if (fd !== undefined) {
        fsyncSync(fd);
        seek.digest = manifest.digest;
        this.cacheAudioIndex(header.blobId, seek);
      }
      complete = true;
      return { blobId: header.blobId, scopeId: header.scopeId, ...manifest, ...retention };
    } finally {
      buffer.fill(0);
      if (fd !== undefined) {
        closeSync(fd);
        if (!complete) rmSync(path, { force: true });
      }
    }
  }
  info(blobId: string): BlobInfo {
    const { header, manifest } = this.lookupManifest(blobId);
    return { blobId: header.blobId, scopeId: header.scopeId, ...manifest };
  }
  private audioPath(blobId: string): string {
    return this.vaultPath + "." + this.vaultId + "." + blobId + ".audio";
  }
  private manifestRow(blobId: string, ephemeral: boolean) {
    return this.sqlite
      .query<BlobRow, [string]>(
        `SELECT key_id,scope_id,record FROM ${metadataTable(ephemeral)} WHERE blob_id=?`,
      )
      .get(blobId);
  }
  private manifest(blobId: string, ephemeral: boolean, row = this.manifestRow(blobId, ephemeral)) {
    if (!row) throw new VaultError("input");
    const { envelope: encoded, ...header } = decodeCanonical(EncodedManifest, row.record);
    if (
      header.blobId !== blobId ||
      header.vaultId !== this.vaultId ||
      header.keyId !== row.key_id ||
      header.scopeId !== row.scope_id
    )
      throw new VaultError("integrity");
    const envelope = parseEnvelope(encoded);
    if (envelope.keyVersion !== header.keyVersion) throw new VaultError("integrity");
    this.requireNonce(header.keyId, "blob-manifest/v1", envelope);
    const manifest = this.withKey(header, "blob-manifest/v1", (key) => {
      const bytes = open(key, envelope, { purpose: "blob-manifest/v1", ...header });
      try {
        return ephemeral
          ? decodeCanonical(EphemeralManifest, bytes)
          : { ...decodeCanonical(DurableManifest, bytes), retentionPolicy: "durable" as const };
      } finally {
        bytes.fill(0);
      }
    });
    if (
      manifest.chunks !== Math.ceil(manifest.bytes / chunkBytes) ||
      (!ephemeral &&
        this.sqlite
          .query<{ count: number }, [string]>(
            "SELECT count(*) AS count FROM encrypted_blobs WHERE blob_id=?",
          )
          .get(blobId)?.count !== manifest.chunks)
    )
      throw new VaultError("integrity");
    if (manifest.retentionPolicy === "ephemeral_audio") {
      const { seekDigest, ...info } = manifest;
      return { header, manifest: info, seekDigest };
    }
    return { header, manifest, seekDigest: undefined };
  }
  private lookupManifest(blobId: string) {
    const durable = this.manifestRow(blobId, false);
    return durable ? this.manifest(blobId, false, durable) : this.manifest(blobId, true);
  }
  *read(blobId: string): Generator<Buffer> {
    const { header, manifest, seekDigest } = this.lookupManifest(blobId);
    const seek = new AudioSeekIndex(header.scopeId, manifest.digest);
    const hash = createHash("sha256");
    let fd: number | undefined;
    try {
      if (manifest.retentionPolicy === "ephemeral_audio") {
        fd = openAudioFile(this.audioPath(header.blobId));
      }
      for (let index = 0; index < manifest.chunks; index++) {
        const row =
          fd === undefined
            ? this.sqlite
                .query<
                  { key_id: string; content_hash: string; record: Uint8Array },
                  [string, number]
                >(
                  "SELECT key_id,content_hash,record FROM encrypted_blobs WHERE blob_id=? AND chunk_index=?",
                )
                .get(blobId, index)
            : null;
        const fileRecord = fd === undefined ? null : readFileRecord(fd);
        if (row && row.key_id !== header.keyId) throw new VaultError("integrity");
        const chunkRecord = row ? decodeCanonical(EncodedChunk, row.record) : fileRecord?.chunk;
        if (!chunkRecord) throw new VaultError("integrity");
        const bytes = openChunk(
          header,
          manifest.bytes,
          index,
          chunkRecord,
          row?.content_hash ?? fileRecord!.contentHash,
          this.withKey,
          this.requireNonce,
        );
        if (fileRecord) seek.add(fileRecord.contentHash, fileRecord.frameBytes);
        hash.update(bytes);
        if (index === manifest.chunks - 1) {
          try {
            if (hash.digest("base64url") !== manifest.digest) throw new VaultError("integrity");
            if (fd !== undefined) seek.verifyEnd(fd, seekDigest);
          } catch (error) {
            bytes.fill(0);
            throw error;
          }
        }
        yield bytes;
      }
      if (fd !== undefined) this.cacheAudioIndex(blobId, seek);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  readAudioRange(blobId: string, start: number, end: number) {
    const { header, manifest, seekDigest } = this.manifest(blobId, true);
    if (
      manifest.retentionPolicy !== "ephemeral_audio" ||
      Date.parse(manifest.expiresAt) <= Date.now() ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > manifest.bytes
    )
      throw new VaultError("input");
    let seek = this.audioIndices.get(blobId);
    if (
      !seek ||
      seek.scopeId !== header.scopeId ||
      seek.digest !== manifest.digest ||
      seek.footerDigest !== seekDigest
    ) {
      if (seekDigest) {
        seek = AudioSeekIndex.load(
          this.audioPath(blobId),
          header,
          manifest.chunks,
          manifest.digest,
          seekDigest,
        );
        this.cacheAudioIndex(blobId, seek);
      } else {
        for (const bytes of this.read(blobId)) bytes.fill(0);
        seek = this.audioIndices.get(blobId);
      }
      if (!seek || seek.digest !== manifest.digest || seek.scopeId !== header.scopeId)
        throw new VaultError("integrity");
    }
    const bytes = seek.readRange(
      this.audioPath(blobId),
      header,
      manifest.bytes,
      start,
      end,
      this.withKey,
      this.requireNonce,
    );
    if (Date.parse(manifest.expiresAt) > Date.now()) return bytes;
    bytes.fill(0);
    throw new VaultError("input");
  }

  ephemeralIds(): string[] {
    return this.sqlite
      .query<{ blob_id: string }, []>(
        "SELECT blob_id FROM ephemeral_blob_manifests ORDER BY blob_id",
      )
      .all()
      .map(({ blob_id }) => blob_id);
  }

  purgeExpiredBlobs(
    options: BlobPurgeOptions,
    durableReferences: () => ReadonlySet<string>,
  ): BlobPurgeReport {
    const now = options.now ?? new Date();
    const cutoff = now instanceof Date ? now.getTime() : Date.parse(now);
    if (!Number.isFinite(cutoff)) throw new VaultError("input");
    let protectedIds: ReadonlySet<string> | undefined;
    const purgedBlobIds: string[] = [];
    let reclaimedBytes = 0,
      skippedDurableCount = 0;
    for (const blobId of this.ephemeralIds()) {
      const { manifest } = this.manifest(blobId, true);
      if (manifest.retentionPolicy !== "ephemeral_audio" || Date.parse(manifest.expiresAt) > cutoff)
        continue;
      protectedIds ??= durableReferences();
      if (protectedIds.has(blobId) || this.manifestRow(blobId, false)) {
        skippedDurableCount++;
        continue;
      }
      rmSync(this.audioPath(blobId), { force: true });
      this.audioIndices.delete(blobId);
      this.sqlite.query("DELETE FROM ephemeral_blob_manifests WHERE blob_id=?").run(blobId);
      reclaimedBytes += manifest.bytes;
      purgedBlobIds.push(blobId);
    }
    const directory = dirname(this.vaultPath);
    const prefix = basename(this.vaultPath) + ".";
    const isUuid = Schema.is(UuidString);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const { name } = entry;
      if (!entry.isFile() || !name.startsWith(prefix)) continue;
      const [vaultId, blobId, extension, extra] = name.slice(prefix.length).split(".");
      if (extension !== "audio" || extra !== undefined || !isUuid(vaultId) || !isUuid(blobId))
        continue;
      if (vaultId === this.vaultId) {
        if (this.manifestRow(blobId, true)) continue;
        protectedIds ??= durableReferences();
        if (protectedIds.has(blobId)) continue;
      }
      rmSync(join(directory, name), { force: true });
    }
    return { purgedBlobIds, reclaimedBytes, skippedDurableCount };
  }
  readAll(blobId: string, maximum = 10 * 1024 * 1024): Buffer {
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > maximumBytes)
      throw new VaultError("input");
    const info = this.info(blobId);
    if (info.bytes > maximum) throw new VaultError("input");
    const output = Buffer.alloc(info.bytes);
    let offset = 0,
      complete = false;
    try {
      for (const part of this.read(blobId)) {
        output.set(part, offset);
        offset += part.length;
        part.fill(0);
      }
      complete = true;
      return output;
    } finally {
      if (!complete) output.fill(0);
    }
  }
  verify(): void {
    for (const id of this.ephemeralIds()) {
      if (this.manifestRow(id, false)) throw new VaultError("integrity");
      this.manifest(id, true);
    }
    let chunks = 0;
    for (const row of this.sqlite
      .query<{ blob_id: string }, []>("SELECT blob_id FROM blob_manifests ORDER BY blob_id")
      .iterate()) {
      chunks += this.info(row.blob_id).chunks;
      for (const part of this.read(row.blob_id)) part.fill(0);
    }
    if (
      this.sqlite
        .query<{ count: number }, []>("SELECT count(*) AS count FROM encrypted_blobs")
        .get()?.count !== chunks
    )
      throw new VaultError("integrity");
  }
}
