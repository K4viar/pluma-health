import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { DeltaReducers, Vault } from "./vault";
import { VaultError } from "./format";
import { maximumDeltaBytes, sha256 } from "./delta-format";
import { publishSnapshot } from "./snapshot";

type DeltaSource = string | Buffer;

export interface DeltaExportOptions {
  directory: string;
  fromDeviceSeq?: number | undefined;
  throughDeviceSeq?: number | undefined;
}

export interface DeltaApplyOptions {
  confirmation: "APLICAR";
  sourceSha256: string;
  targetStamp: string;
  safetyDirectory: string;
  actor?: NativeActor;
  signal?: AbortSignal | undefined;
}

function readDeltaFile(path: string): Buffer {
  if (!path.endsWith(".plumadelta")) throw new VaultError("input");
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size < 1 || stat.size > maximumDeltaBytes)
        throw new VaultError("integrity");
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const length = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!length) throw new VaultError("integrity");
        offset += length;
      }
      if (fstatSync(fd).size !== stat.size) throw new VaultError("integrity");
      return bytes;
    } finally {
      closeSync(fd);
    }
  } catch {
    throw new VaultError("integrity");
  }
}

export function exportDelta(vault: Vault, options: DeltaExportOptions) {
  const { bytes, fields, publicationId } = vault.packDelta(
    options.fromDeviceSeq,
    options.throughDeviceSeq,
  );
  let digest = sha256(bytes);
  const directory = resolve(options.directory);
  const path = join(directory, publicationId + ".plumadelta");
  const staging = mkdtempSync(join(directory, ".delta-"));
  try {
    const partial = join(staging, "delta.partial");
    const fd = openSync(partial, "wx", 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(partial, path);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      const published = readDeltaFile(path);
      if (vault.deltaPublicationId(published) !== publicationId) throw new VaultError("integrity");
      digest = sha256(published);
    }
    return { path, sha256: digest, ...fields };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function inspectDelta(vault: Vault, source: DeltaSource, reducers?: DeltaReducers) {
  return vault.previewDelta(typeof source === "string" ? readDeltaFile(source) : source, reducers);
}

export async function applyDelta(
  vault: Vault,
  source: DeltaSource,
  reducers: DeltaReducers,
  options: DeltaApplyOptions,
) {
  if (options.confirmation !== "APLICAR") throw new VaultError("input");
  const bytes = typeof source === "string" ? readDeltaFile(source) : Buffer.from(source);
  if (sha256(bytes) !== options.sourceSha256) throw new VaultError("conflict");
  const preview = vault.previewDelta(bytes);
  if (preview.targetStamp !== options.targetStamp) throw new VaultError("conflict");
  const safety = preview.imported
    ? await publishSnapshot(vault, options.safetyDirectory, options.safetyDirectory, {
        exclusive: true,
        signal: options.signal,
      })
    : null;
  try {
    options.signal?.throwIfAborted();
    const summary = vault.commitDelta(
      bytes,
      options,
      reducers.projection,
      options.actor ?? null,
      reducers.validate,
    );
    return { ...summary, safety };
  } catch (error) {
    if (safety) rmSync(safety.path, { force: true });
    throw error;
  }
}
