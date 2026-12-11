import { constants, Database } from "bun:sqlite";
import { linkSymbols, ptr, read } from "bun:ffi";
import { createHash } from "node:crypto";
import { lstatSync, type BigIntStats } from "node:fs";
import { imageProofPage, maskImageProofPage, proofPageBytes } from "./image-proof";

function sameVersion(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

function physicalDigest(
  sqlite: Database,
  fileSize: bigint,
  proof: ReturnType<typeof imageProofPage>,
): string | null {
  const pageStart = BigInt(proof.page - 1) * BigInt(proofPageBytes);
  if (fileSize % BigInt(proofPageBytes) !== 0n || pageStart + BigInt(proofPageBytes) > fileSize)
    return null;
  if (process.arch !== "x64" && process.arch !== "arm64") return null;
  const file = new BigUint64Array(1);
  if (sqlite.fileControl("main", constants.SQLITE_FCNTL_FILE_POINTER, file) !== 0 || !file[0])
    return null;
  const handle = file[0];
  const methods = read.ptr(handle);
  if (!methods || read.i32(methods) < 1) return null;
  const pointerBytes = file.BYTES_PER_ELEMENT;
  const readFunction = read.ptr(methods, 2 * pointerBytes);
  const sizeFunction = read.ptr(methods, 6 * pointerBytes);
  if (!readFunction || !sizeFunction) return null;
  const vfs = linkSymbols({
    xRead: { ptr: BigInt(readFunction), args: ["ptr", "ptr", "i32", "i64"], returns: "i32" },
    xFileSize: { ptr: BigInt(sizeFunction), args: ["ptr", "ptr"], returns: "i32" },
  });
  try {
    const size = new BigInt64Array(1);
    const matchesSize = () =>
      vfs.symbols.xFileSize(handle, ptr(size)) === 0 && size[0] === fileSize;
    if (!matchesSize()) return null;
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    const hash = createHash("sha256").update("pluma/verified-image/v2:" + proof.page + ":");
    for (let offset = 0n; offset < fileSize; offset += BigInt(buffer.length)) {
      const remaining = fileSize - offset;
      const length = remaining < BigInt(buffer.length) ? Number(remaining) : buffer.length;
      if (vfs.symbols.xRead(handle, ptr(buffer), length, offset) !== 0) return null;
      if (offset === 0n && (buffer.readUInt16BE(16) !== proofPageBytes || buffer[20] !== 0))
        return null;
      if (pageStart >= offset && pageStart < offset + BigInt(length)) {
        const start = Number(pageStart - offset);
        if (!maskImageProofPage(buffer.subarray(start, start + proofPageBytes), proof.slot))
          return null;
      }
      hash.update(buffer.subarray(0, length));
    }
    return matchesSize() ? hash.digest("hex") : null;
  } finally {
    vfs.close();
  }
}

function emptyJournals(path: string): boolean {
  return ["-wal", "-journal"].every((suffix) => {
    const file = lstatSync(path + suffix, { throwIfNoEntry: false });
    return !file || (file.isFile() && file.size === 0);
  });
}

function stillAtPath(
  sqlite: Database,
  path: string,
  size: bigint,
  digest: string,
  proof: ReturnType<typeof imageProofPage>,
): boolean {
  const moved = new Int32Array([-1, 0]);
  const result = sqlite.fileControl("main", constants.SQLITE_FCNTL_HAS_MOVED, moved);
  if (result === 0) return moved[0] === 0;
  if (result !== 12) return false;
  using current = new Database(path, { readonly: true, create: false, strict: true });
  return physicalDigest(current, size, proof) === digest;
}

export class VerifiedImage {
  private constructor(
    readonly digest: string,
    private readonly file: BigIntStats,
  ) {}

  unchangedFrom(previous: VerifiedImage): boolean {
    return this.digest === previous.digest && sameVersion(this.file, previous.file);
  }

  static canReadCleanFile(path: string): boolean {
    try {
      return emptyJournals(path);
    } catch {
      return false;
    }
  }

  static checkpoint(sqlite: Database): boolean {
    if (sqlite.inTransaction) return false;
    try {
      const result = sqlite
        .query<{ busy: number; log: number; checkpointed: number }, []>(
          "PRAGMA wal_checkpoint(TRUNCATE)",
        )
        .get();
      return result?.busy === 0 && result.log === 0 && result.checkpointed === 0;
    } catch {
      return false;
    }
  }

  static capture(sqlite: Database, path: string): VerifiedImage | null {
    if (!sqlite.inTransaction || sqlite.filename !== path) return null;
    try {
      sqlite.exec("DELETE FROM main.vault_metadata WHERE 0");
      if (!emptyJournals(path)) return null;
      const before = lstatSync(path, { bigint: true });
      if (!before.isFile() || before.size === 0n) return null;
      const proof = imageProofPage(sqlite);
      const digest = physicalDigest(sqlite, before.size, proof);
      if (!digest || !stillAtPath(sqlite, path, before.size, digest, proof)) return null;
      const after = lstatSync(path, { bigint: true });
      if (!sameVersion(before, after) || !emptyJournals(path)) return null;
      return new VerifiedImage(digest, after);
    } catch {
      return null;
    }
  }
}
