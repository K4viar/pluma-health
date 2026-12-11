import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { canonicalBytes } from "@pluma/vault-crypto";
import { newId } from "@pluma/shared/ids";
import { CheckpointSchema, VaultError, decodeCanonical } from "./format";
import type { SignedCheckpoint } from "./format";
import type { Vault } from "./vault";
const maximumBytes = 8192;
export function readCheckpoint(path: string): SignedCheckpoint {
  const handle = openSync(path, "r");
  try {
    const stat = fstatSync(handle);
    if (!stat.isFile() || stat.size === 0 || stat.size > maximumBytes)
      throw new VaultError("integrity");
    const bytes = Buffer.alloc(maximumBytes + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(handle, bytes, count, bytes.length - count, null);
      if (!read) break;
      count += read;
    }
    if (count > maximumBytes || count !== stat.size) throw new VaultError("integrity");
    return decodeCanonical(CheckpointSchema, bytes.subarray(0, count));
  } finally {
    closeSync(handle);
  }
}
export function publishCheckpoint(
  vault: Vault,
  directory: string,
): { path: string; sha256: string } {
  const checkpoint = vault.verify().checkpoint;
  const bytes = canonicalBytes(checkpoint, maximumBytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const path = join(
    resolve(directory),
    vault.vaultId + "-g" + checkpoint.throughGlobalSeq + "-" + sha256 + ".plumacheckpoint",
  );
  const partial = join(resolve(directory), newId() + ".partial");
  let claimed = false;
  try {
    const handle = openSync(partial, "wx", 0o600);
    claimed = true;
    try {
      writeFileSync(handle, bytes);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    if (!canonicalBytes(readCheckpoint(partial)).equals(bytes)) throw new VaultError("integrity");
    try {
      linkSync(partial, path);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      if (!canonicalBytes(readCheckpoint(path)).equals(bytes)) throw new VaultError("integrity");
    }
    return { path, sha256 };
  } finally {
    if (claimed) rmSync(partial, { force: true });
  }
}
