import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fileFlags,
  createReadStream,
  createWriteStream,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  statfsSync,
} from "node:fs";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, createZstdCompress, createZstdDecompress } from "node:zlib";
import { isRepositoryManifest, materializeRepositoryImage } from "./backup-repository";
import { VaultError } from "./format";

const zstdMagic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export async function compressSnapshot(
  source: string,
  target: string,
  expectedSha256: string,
  signal?: AbortSignal,
) {
  const copy = await transformSnapshot(source, target, {
    compress: true,
    maximumBytes: Number.MAX_SAFE_INTEGER,
    signal,
  });
  if (copy.sourceSha256 !== expectedSha256) throw new VaultError("integrity");
  return copy.sha256;
}

export async function expandSnapshot(
  source: string | Uint8Array,
  target: string,
  options: { maximumBytes?: number; signal?: AbortSignal | undefined } = {},
) {
  if (typeof source === "string" && isRepositoryManifest(source))
    return materializeRepositoryImage(source, target, options);
  const { bavail, bsize } = statfsSync(dirname(target));
  return transformSnapshot(source, target, {
    compress: false,
    maximumBytes: Math.min(options.maximumBytes ?? Number.MAX_SAFE_INTEGER, bavail * bsize),
    signal: options.signal,
  });
}

async function transformSnapshot(
  source: string | Uint8Array,
  target: string,
  options: { compress: boolean; maximumBytes: number; signal: AbortSignal | undefined },
): Promise<{ sourceSha256: string; sha256: string; bytes: number }> {
  let fd: number | undefined;
  try {
    let input: Readable;
    let inputBytes: number;
    const magic = Buffer.alloc(zstdMagic.length);
    if (typeof source === "string") {
      fd = openSync(source, fileFlags.O_RDONLY | fileFlags.O_NONBLOCK | fileFlags.O_NOFOLLOW);
      const stat = fstatSync(fd);
      const entry = lstatSync(source);
      if (!stat.isFile() || !entry.isFile() || stat.ino !== entry.ino || stat.dev !== entry.dev)
        throw new VaultError("input");
      inputBytes = stat.size;
      if (!options.compress && readSync(fd, magic, 0, magic.length, 0) !== magic.length)
        throw new VaultError("integrity");
      input = createReadStream(source, { fd, autoClose: false, start: 0 });
    } else {
      inputBytes = source.byteLength;
      magic.set(source.subarray(0, magic.length));
      input = Readable.from([source]);
    }
    if (!inputBytes || (!options.compress && !magic.equals(zstdMagic)))
      throw new VaultError("integrity");
    const codec = options.compress
      ? createZstdCompress({
          params: {
            [constants.ZSTD_c_compressionLevel]: 22,
            [constants.ZSTD_c_checksumFlag]: 1,
          },
          pledgedSrcSize: inputBytes,
        })
      : createZstdDecompress({
          params: { [constants.ZSTD_d_windowLogMax]: 27 },
          rejectGarbageAfterEnd: true,
        });
    const sourceHash = createHash("sha256");
    const outputHash = createHash("sha256");
    let consumed = 0;
    let bytes = 0;
    await pipeline(
      input,
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          consumed += chunk.length;
          sourceHash.update(chunk);
          callback(null, chunk);
        },
      }),
      codec,
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > options.maximumBytes) {
            callback(new VaultError("input"));
            return;
          }
          outputHash.update(chunk);
          callback(null, chunk);
        },
      }),
      createWriteStream(target, { flags: "wx", mode: 0o600 }),
      options.signal ? { signal: options.signal } : {},
    );
    if (
      !bytes ||
      consumed !== inputBytes ||
      codec.bytesWritten !== inputBytes ||
      (fd !== undefined && fstatSync(fd).size !== inputBytes)
    )
      throw new VaultError("integrity");
    const written = openSync(target, "r+");
    try {
      fsyncSync(written);
    } finally {
      closeSync(written);
    }
    return { sourceSha256: sourceHash.digest("hex"), sha256: outputHash.digest("hex"), bytes };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
