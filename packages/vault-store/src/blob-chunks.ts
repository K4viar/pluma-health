import { UuidString } from "@pluma/contracts/schema";
import { hashEnvelope, open, parseEnvelope, type EncryptedEnvelope } from "@pluma/vault-crypto";
import { Schema } from "effect";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { decodeCanonical, VaultError } from "./format";

export const chunkBytes = 65536;
export const Hash = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
export const Header = Schema.Struct({
  version: Schema.Literal(1),
  vaultId: UuidString,
  scopeId: UuidString,
  keyId: UuidString,
  keyVersion: Schema.Int.check(Schema.isGreaterThan(0)),
  blobId: UuidString,
});
export const EncodedChunk = Schema.Struct({
  ...Header.fields,
  index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  envelope: Schema.Unknown,
});
const ChunkFileRecord = Schema.Struct({ contentHash: Hash, chunk: EncodedChunk });
export type BlobHeader = (typeof Header)["Type"];
type Purpose = "blob/v1" | "blob-manifest/v1";
export type WithKey = <A>(
  header: Pick<BlobHeader, "scopeId" | "keyId" | "keyVersion">,
  purpose: Purpose,
  work: (key: Buffer) => A,
) => A;

export function openAudioFile(path: string) {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    if (!fstatSync(fd).isFile()) throw new VaultError("integrity");
    return fd;
  } catch {
    if (fd !== undefined) closeSync(fd);
    throw new VaultError("integrity");
  }
}

export function readFileRecord(fd: number, position: number | null = null) {
  const size = Buffer.alloc(4);
  if (readSync(fd, size, 0, 4, position) !== 4) throw new VaultError("integrity");
  const length = size.readUInt32BE();
  if (length < 1 || length > chunkBytes * 2) throw new VaultError("integrity");
  const record = Buffer.alloc(length);
  if (readSync(fd, record, 0, length, position === null ? null : position + 4) !== length)
    throw new VaultError("integrity");
  return { ...decodeCanonical(ChunkFileRecord, record), frameBytes: length + 4 };
}
export type RequireNonce = (keyId: string, purpose: string, envelope: EncryptedEnvelope) => void;
export function openChunk(
  header: BlobHeader,
  totalBytes: number,
  index: number,
  chunkRecord: typeof EncodedChunk.Type,
  contentHash: string,
  withKey: WithKey,
  requireNonce: RequireNonce,
) {
  const { envelope: encoded, ...chunk } = chunkRecord;
  if (
    chunk.index !== index ||
    chunk.blobId !== header.blobId ||
    chunk.vaultId !== header.vaultId ||
    chunk.scopeId !== header.scopeId ||
    chunk.keyId !== header.keyId ||
    chunk.keyVersion !== header.keyVersion
  )
    throw new VaultError("integrity");
  const envelope = parseEnvelope(encoded),
    context = { purpose: "blob/v1", ...chunk };
  if (
    envelope.keyVersion !== header.keyVersion ||
    hashEnvelope(context, envelope).toString("base64url") !== contentHash
  )
    throw new VaultError("integrity");
  requireNonce(header.keyId, "blob/v1", envelope);
  const bytes = withKey(header, "blob/v1", (key) => open(key, envelope, context));
  if (bytes.length !== Math.min(chunkBytes, totalBytes - index * chunkBytes)) {
    bytes.fill(0);
    throw new VaultError("integrity");
  }
  return bytes;
}

const indexEntryBytes = 4 + 32;
function readFooter(fd: number, count: number, expectedDigest: string) {
  const footer = Buffer.alloc(count * indexEntryBytes);
  const offset = fstatSync(fd).size - footer.length;
  if (
    offset < count * 5 ||
    offset > count * (chunkBytes * 2 + 4) ||
    readSync(fd, footer, 0, footer.length, offset) !== footer.length ||
    createHash("sha256").update(footer).digest("base64url") !== expectedDigest
  )
    throw new VaultError("integrity");
  return { footer, offset };
}

export class AudioSeekIndex {
  private readonly frames: { offset: number; hash: string; frameBytes: number }[] = [];
  footerDigest?: string;
  private fileBytes = 0;
  constructor(
    readonly scopeId: string,
    public digest = "",
  ) {}

  add(hash: string, frameBytes: number) {
    if (frameBytes < 5 || frameBytes > chunkBytes * 2 + 4) throw new VaultError("integrity");
    this.frames.push({ hash, offset: this.fileBytes, frameBytes });
    this.fileBytes += frameBytes;
  }
  private footer() {
    const bytes = Buffer.alloc(this.frames.length * indexEntryBytes);
    for (const [i, frame] of this.frames.entries()) {
      const offset = i * indexEntryBytes;
      bytes.writeUInt32BE(frame.frameBytes, offset);
      bytes.write(frame.hash, offset + 4, 32, "base64url");
    }
    return bytes;
  }
  writeFooter(fd: number) {
    const footer = this.footer();
    if (writeSync(fd, footer) !== footer.length) throw new VaultError("integrity");
    this.footerDigest = createHash("sha256").update(footer).digest("base64url");
    return this.footerDigest;
  }
  static load(
    path: string,
    header: BlobHeader,
    chunks: number,
    digest: string,
    footerDigest: string,
  ) {
    const fd = openAudioFile(path);
    try {
      const { footer, offset } = readFooter(fd, chunks, footerDigest);
      const seek = new AudioSeekIndex(header.scopeId, digest);
      for (let i = 0; i < footer.length; i += indexEntryBytes) {
        seek.add(footer.toString("base64url", i + 4, i + indexEntryBytes), footer.readUInt32BE(i));
      }
      if (seek.fileBytes !== offset) throw new VaultError("integrity");
      seek.footerDigest = footerDigest;
      return seek;
    } finally {
      closeSync(fd);
    }
  }
  verifyEnd(fd: number, footerDigest?: string) {
    if (!footerDigest) {
      if (fstatSync(fd).size !== this.fileBytes) throw new VaultError("integrity");
      return;
    }
    const { footer, offset } = readFooter(fd, this.frames.length, footerDigest);
    if (offset !== this.fileBytes || !this.footer().equals(footer))
      throw new VaultError("integrity");
    this.footerDigest = footerDigest;
  }
  readRange(
    path: string,
    header: BlobHeader,
    totalBytes: number,
    start: number,
    end: number,
    withKey: WithKey,
    requireNonce: RequireNonce,
  ) {
    const output = Buffer.alloc(end - start);
    const fd = openAudioFile(path);
    try {
      const footerBytes = this.footerDigest ? this.frames.length * indexEntryBytes : 0;
      if (fstatSync(fd).size !== this.fileBytes + footerBytes) throw new VaultError("integrity");
      for (
        let index = Math.floor(start / chunkBytes);
        index < Math.ceil(end / chunkBytes);
        index++
      ) {
        const entry = this.frames[index]!;
        const record = readFileRecord(fd, entry.offset);
        if (record.contentHash !== entry.hash || record.frameBytes !== entry.frameBytes)
          throw new VaultError("integrity");
        const chunk = openChunk(
          header,
          totalBytes,
          index,
          record.chunk,
          entry.hash,
          withKey,
          requireNonce,
        );
        const origin = index * chunkBytes;
        try {
          output.set(
            chunk.subarray(Math.max(0, start - origin), Math.min(chunk.length, end - origin)),
            Math.max(0, origin - start),
          );
        } finally {
          chunk.fill(0);
        }
      }
      return output;
    } catch (error) {
      output.fill(0);
      throw error;
    } finally {
      closeSync(fd);
    }
  }
}
