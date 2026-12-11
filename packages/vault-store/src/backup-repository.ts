import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { constants as zlib, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { VaultError } from "./format";
import { RepositoryRowImage, repositoryRows } from "./repository-row-image";

const magic = Buffer.from("PLUMAREP1\n");
const hashPattern = /^[0-9a-f]{64}$/u;
const vaultPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const chunkMaximum = 1024 * 1024;
const fanout = 128;
const maxDepth = 8;
const manifestMaximum = 4096;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

interface Manifest {
  readonly vaultId: string;
  readonly root: string;
  readonly depth: number;
  readonly bytes: number;
  readonly imageSha256: string;
  readonly layout: "rows-v1";
  readonly streamSha256: string;
}

export function readRegular(path: string, maximum: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    const entry = lstatSync(path);
    if (
      !stat.isFile() ||
      !entry.isFile() ||
      stat.ino !== entry.ino ||
      stat.dev !== entry.dev ||
      stat.size < 1 ||
      stat.size > maximum
    )
      throw new VaultError("integrity");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw new VaultError("integrity");
      offset += count;
    }
    if (fstatSync(fd).size !== stat.size) throw new VaultError("integrity");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function isRepositoryManifest(path: string): boolean {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) throw new VaultError("input");
    const prefix = Buffer.alloc(magic.length);
    return readSync(fd, prefix, 0, prefix.length, 0) === prefix.length && prefix.equals(magic);
  } finally {
    closeSync(fd);
  }
}

function parseManifest(path: string): { manifest: Manifest; encoded: Buffer } {
  const encoded = readRegular(path, manifestMaximum);
  if (!encoded.subarray(0, magic.length).equals(magic)) throw new VaultError("integrity");
  let value: unknown;
  try {
    value = JSON.parse(encoded.subarray(magic.length).toString("utf8"));
  } catch {
    throw new VaultError("integrity");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new VaultError("integrity");
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Every manifest field is validated below before the value is used.
  const m = value as Manifest;
  if (
    Object.keys(m).length !== 7 ||
    m.layout !== "rows-v1" ||
    typeof m.streamSha256 !== "string" ||
    !hashPattern.test(m.streamSha256) ||
    typeof m.vaultId !== "string" ||
    !vaultPattern.test(m.vaultId) ||
    typeof m.root !== "string" ||
    !hashPattern.test(m.root) ||
    typeof m.imageSha256 !== "string" ||
    !hashPattern.test(m.imageSha256) ||
    !Number.isSafeInteger(m.depth) ||
    m.depth < 0 ||
    m.depth > maxDepth ||
    !Number.isSafeInteger(m.bytes) ||
    m.bytes < 512
  )
    throw new VaultError("integrity");
  return { manifest: m, encoded };
}

export function directory(path: string, create: boolean): string {
  if (create) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
    }
  }
  if (!lstatSync(path).isDirectory()) throw new VaultError("input");
  return path;
}

function objectPath(root: string, vaultId: string, id: string, create: boolean): string {
  if (!vaultPattern.test(vaultId) || !hashPattern.test(id)) throw new VaultError("integrity");
  const base = directory(join(root, ".pluma-repository-v1"), create);
  const vault = directory(join(base, vaultId), create);
  return join(directory(join(vault, id.slice(0, 2)), create), id);
}

export function publishBytes(target: string, bytes: Buffer): boolean {
  const matches = () => {
    try {
      if (!readRegular(target, bytes.length).equals(bytes)) throw new VaultError("integrity");
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
      throw error;
    }
  };
  if (matches()) return false;
  const partial = join(dirname(target), ".partial-" + randomBytes(16).toString("hex"));
  try {
    const fd = openSync(partial, "wx", 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(partial, target);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST" && matches())
        return false;
      throw error;
    }
    if (!matches()) throw new VaultError("integrity");
    return true;
  } finally {
    rmSync(partial, { force: true });
  }
}

function put(root: string, vaultId: string, data: Buffer): string {
  const id = digest(data);
  publishBytes(objectPath(root, vaultId, id, true), data);
  return id;
}

function get(root: string, vaultId: string, id: string): Buffer {
  const data = readRegular(objectPath(root, vaultId, id, false), chunkMaximum + 1);
  if (digest(data) !== id) throw new VaultError("integrity");
  return data;
}

function leaf(bytes: Buffer): Buffer {
  const compressed = zstdCompressSync(bytes, { params: { [zlib.ZSTD_c_compressionLevel]: 6 } });
  return compressed.length < bytes.length
    ? Buffer.concat([Buffer.from([1]), compressed])
    : Buffer.concat([Buffer.from([0]), bytes]);
}

async function fileDigest(path: string, signal?: AbortSignal) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    const entry = lstatSync(path);
    if (!stat.isFile() || !entry.isFile() || stat.ino !== entry.ino || stat.dev !== entry.dev)
      throw new VaultError("integrity");
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(chunkMaximum);
    let total = 0;
    while (total < stat.size) {
      signal?.throwIfAborted();
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - total), total);
      if (!read) throw new VaultError("integrity");
      hash.update(buffer.subarray(0, read));
      total += read;
      // eslint-disable-next-line no-await-in-loop -- Preserve ordered traversal and bound memory while yielding to cancellation.
      await setImmediate();
    }
    const after = fstatSync(fd);
    if (
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ctimeMs !== stat.ctimeMs
    )
      throw new VaultError("integrity");
    return { sha256: hash.digest("hex"), bytes: stat.size };
  } finally {
    closeSync(fd);
  }
}

// Only authenticated, already encrypted SQLite images are supplied by prepareSnapshot.
// Logical row boundaries remain stable even when VACUUM rearranges every physical page.
export async function publishRepositoryImage(
  source: string,
  target: string,
  vaultId: string,
  expectedSha256: string,
  signal?: AbortSignal,
  validate?: (path: string) => void,
): Promise<string> {
  const root = dirname(target);
  const before = await fileDigest(source, signal);
  if (before.sha256 !== expectedSha256) throw new VaultError("integrity");
  const streamHash = createHash("sha256");
  const buffer = Buffer.alloc(chunkMaximum);
  let bytes = 0;
  {
    const nodes: string[][] = [[]];
    let depth = 0;
    const add = (level: number, id: string) => {
      if (level > maxDepth) throw new VaultError("input");
      depth = Math.max(depth, level);
      const group = (nodes[level] ??= []);
      group.push(id);
      if (group.length === fanout) {
        const parent = put(
          root,
          vaultId,
          Buffer.concat([Buffer.from([2]), ...group.map((h) => Buffer.from(h, "hex"))]),
        );
        group.length = 0;
        add(level + 1, parent);
      }
    };
    let used = 0;
    let previousTable = -1;
    const flush = () => {
      if (used) add(0, put(root, vaultId, leaf(buffer.subarray(0, used))));
      used = 0;
    };
    for (const row of repositoryRows(source)) {
      signal?.throwIfAborted();
      streamHash.update(row.bytes);
      bytes += row.bytes.length;
      if (!Number.isSafeInteger(bytes)) throw new VaultError("input");
      if (previousTable !== row.table || used + row.bytes.length > chunkMaximum) {
        flush();
        // eslint-disable-next-line no-await-in-loop -- Preserve ordered traversal and bound memory while yielding to cancellation.
        await setImmediate();
      }
      previousTable = row.table;
      // Large encrypted blob/fact records are isolated; smaller records use
      // content-defined boundaries that resynchronize after additions.
      if (row.bytes.length >= 65536) {
        flush();
        for (let offset = 0; offset < row.bytes.length; offset += chunkMaximum) {
          add(0, put(root, vaultId, leaf(row.bytes.subarray(offset, offset + chunkMaximum))));
          // eslint-disable-next-line no-await-in-loop -- Preserve ordered traversal and bound memory while yielding to cancellation.
          await setImmediate();
        }
      } else {
        row.bytes.copy(buffer, used);
        used += row.bytes.length;
        if (used >= 32768 && (createHash("sha256").update(row.bytes).digest()[0]! & 15) === 0) {
          flush();
          // eslint-disable-next-line no-await-in-loop -- Preserve ordered traversal and bound memory while yielding to cancellation.
          await setImmediate();
        }
      }
    }
    flush();
    if ((await fileDigest(source, signal)).sha256 !== expectedSha256)
      throw new VaultError("integrity");
    for (let level = 0; level < depth; level++) {
      const group = nodes[level] ?? [];
      if (group.length) {
        add(
          level + 1,
          put(
            root,
            vaultId,
            Buffer.concat([Buffer.from([2]), ...group.map((h) => Buffer.from(h, "hex"))]),
          ),
        );
        group.length = 0;
      }
    }
    const top = nodes[depth]!;
    if (top.length > 1) {
      add(
        depth + 1,
        put(
          root,
          vaultId,
          Buffer.concat([Buffer.from([2]), ...top.map((h) => Buffer.from(h, "hex"))]),
        ),
      );
      top.length = 0;
    }
    const rootId = nodes[depth]?.[0];
    if (!rootId) throw new VaultError("integrity");
    const manifest: Manifest = {
      vaultId,
      root: rootId,
      depth,
      bytes,
      imageSha256: expectedSha256,
      layout: "rows-v1",
      streamSha256: streamHash.digest("hex"),
    };
    const encoded = Buffer.concat([magic, Buffer.from(JSON.stringify(manifest))]);
    // Materialize and verify the signed logical snapshot before publishing any recovery point.
    const workspace = mkdtempSync(join(dirname(source), ".repository-check-"));
    const reconstructed = join(workspace, "vault.plumavault");
    try {
      const maximum = statfsSync(workspace);
      const image = new RepositoryRowImage(reconstructed, maximum.bavail * maximum.bsize);
      try {
        await walk(
          root,
          manifest,
          manifest.bytes,
          (chunk) => image.append(chunk),
          undefined,
          signal,
        );
        image.finish();
      } finally {
        image.close();
      }
      validate?.(reconstructed);
      signal?.throwIfAborted();
      publishBytes(target, encoded);
      return digest(encoded);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
}

async function walk(
  root: string,
  manifest: Manifest,
  maximum: number,
  consume: (chunk: Buffer) => void,
  transfer?: (id: string, data: Buffer) => void,
  signal?: AbortSignal,
) {
  if (manifest.bytes > maximum) throw new VaultError("input");
  let total = 0;
  let visits = 0;
  const hash = createHash("sha256");
  const visit = async (id: string, depth: number): Promise<void> => {
    signal?.throwIfAborted();
    // Limit malformed trees, including trees with exponentially repeated nodes.
    if (++visits > manifest.bytes * (manifest.depth + 1)) throw new VaultError("integrity");
    const data = get(root, manifest.vaultId, id);
    if (depth) {
      if (
        data[0] !== 2 ||
        data.length < 33 ||
        data.length > 1 + fanout * 32 ||
        (data.length - 1) % 32 !== 0
      )
        throw new VaultError("integrity");
      for (let offset = 1; offset < data.length; offset += 32)
        // eslint-disable-next-line no-await-in-loop -- Preserve ordered traversal and bound memory while yielding to cancellation.
        await visit(data.subarray(offset, offset + 32).toString("hex"), depth - 1);
    } else {
      if (data[0] !== 0 && data[0] !== 1) throw new VaultError("integrity");
      const chunk =
        data[0] === 0
          ? data.subarray(1)
          : zstdDecompressSync(data.subarray(1), {
              maxOutputLength: chunkMaximum,
              params: { [zlib.ZSTD_d_windowLogMax]: 20 },
              rejectGarbageAfterEnd: true,
            });
      total += chunk.length;
      if (chunk.length < 1 || total > manifest.bytes) throw new VaultError("integrity");
      hash.update(chunk);
      consume(chunk);
      await setImmediate();
    }
    transfer?.(id, data);
  };
  await visit(manifest.root, manifest.depth);
  if (total !== manifest.bytes || hash.digest("hex") !== manifest.streamSha256)
    throw new VaultError("integrity");
}

export async function materializeRepositoryImage(
  source: string,
  target: string,
  options: { maximumBytes?: number; signal?: AbortSignal | undefined } = {},
) {
  const { manifest, encoded } = parseManifest(source);
  const { bavail, bsize } = statfsSync(dirname(target));
  const maximum = Math.min(options.maximumBytes ?? Number.MAX_SAFE_INTEGER, bavail * bsize);
  closeSync(openSync(target, "wx", 0o600));
  let complete = false;
  try {
    const image = new RepositoryRowImage(target, maximum);
    try {
      await walk(
        dirname(source),
        manifest,
        maximum,
        (chunk) => image.append(chunk),
        undefined,
        options.signal,
      );
      image.finish();
    } finally {
      image.close();
    }
    const result = await fileDigest(target, options.signal);
    if (result.bytes > maximum) throw new VaultError("input");
    const fd = openSync(target, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    complete = true;
    return { sourceSha256: digest(encoded), ...result };
  } finally {
    if (!complete) rmSync(target, { force: true });
  }
}

export async function replicateRepositoryImage(
  source: string,
  target: string,
  expectedSha256: string,
  signal?: AbortSignal,
) {
  const { manifest, encoded } = parseManifest(source);
  if (digest(encoded) !== expectedSha256) throw new VaultError("integrity");
  await walk(
    dirname(source),
    manifest,
    manifest.bytes,
    () => undefined,
    (id, data) => {
      publishBytes(objectPath(dirname(target), manifest.vaultId, id, true), data);
    },
    signal,
  );
  signal?.throwIfAborted();
  // A manifest is never published before all reachable objects are verified.
  await walk(dirname(target), manifest, manifest.bytes, () => undefined, undefined, signal);
  publishBytes(target, encoded);
}
