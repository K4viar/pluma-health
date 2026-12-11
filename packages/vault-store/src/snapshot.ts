import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  constants,
  lstatSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { VaultError } from "./format";
import { publishRepositoryImage } from "./backup-repository";
import { compressSnapshot, expandSnapshot } from "./backup-format";
import type { SignedCheckpoint } from "./format";
import { openVault } from "./vault";
import type { Vault } from "./vault";
import type { ClinicalArchiveProfile } from "./clinical-archive";
export interface SnapshotRestoreReceipt extends SnapshotReceipt {
  readonly sourceSha256: string;
}

export interface SnapshotReceipt {
  readonly path: string;
  readonly sha256: string;
  readonly checkpoint: SignedCheckpoint;
  readonly repository?: boolean;
  readonly clinicalArchive?: boolean;
  readonly clinicalProfile?: ClinicalArchiveProfile;
  readonly observedThroughGlobalSeq?: number;
  readonly unchanged?: boolean;
}
export interface RestoreSnapshotOptions {
  readonly sha256?: string;
  readonly checkpoint?: unknown;
  readonly validate?: (vault: Vault) => void | Promise<void>;
}

function streamClosedFile(source: string): string {
  const before = lstatSync(source);
  if (!before.isFile()) throw new VaultError("input");
  const input = openSync(source, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(input);
    const entry = lstatSync(source);
    if (
      !stat.isFile() ||
      !entry.isFile() ||
      stat.size === 0 ||
      stat.ino !== entry.ino ||
      stat.dev !== entry.dev
    )
      throw new VaultError("input");
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(65536);
    let total = 0;
    while (total < stat.size) {
      const count = readSync(input, buffer, 0, Math.min(buffer.length, stat.size - total), null);
      if (!count) throw new VaultError("integrity");
      hash.update(buffer.subarray(0, count));
      total += count;
    }
    if (fstatSync(input).size !== stat.size) throw new VaultError("integrity");
    return hash.digest("hex");
  } finally {
    closeSync(input);
  }
}

export function prepareSnapshot(
  vault: Vault,
  localDirectory: string,
  destinationDirectory: string,
  options: { exclusive?: boolean; repository?: boolean } = {},
) {
  const workspace = mkdtempSync(join(resolve(localDirectory), "snapshot-"));
  try {
    const copy = vault.createVerifiedCopy(workspace, { snapshot: true });
    const snapshotHash = copy.snapshotHash;
    if (!snapshotHash) throw new VaultError("integrity");
    const verifySnapshot = vault.snapshotVerifier(copy.checkpoint, snapshotHash);
    const snapshotId = options.exclusive
      ? randomBytes(32).toString("hex")
      : options.repository
        ? createHash("sha256")
            .update("repository/v1:" + snapshotHash)
            .digest("hex")
        : Buffer.from(snapshotHash, "base64url").toString("hex");
    const path = join(
      resolve(destinationDirectory),
      vault.vaultId + "-g" + copy.checkpoint.throughGlobalSeq + "-" + snapshotId + ".plumavault",
    );
    const verifyExisting = async (signal?: AbortSignal) => {
      const existing = join(workspace, "published.plumavault");
      const expanded = await expandSnapshot(path, existing, { signal });
      if (!options.repository && expanded.bytes !== lstatSync(copy.path).size)
        throw new VaultError("integrity");
      verifySnapshot(existing);
      return expanded.sourceSha256;
    };
    const publish = async (signal?: AbortSignal): Promise<SnapshotReceipt> => {
      let sha256: string;
      if (!options.exclusive && existsSync(path)) sha256 = await verifyExisting(signal);
      else if (options.repository) {
        sha256 = await publishRepositoryImage(
          copy.path,
          path,
          copy.checkpoint.vaultId,
          copy.sha256,
          signal,
          verifySnapshot,
        );
      } else {
        const publication = mkdtempSync(join(resolve(destinationDirectory), ".snapshot-"));
        const partial = join(publication, "vault.partial");
        try {
          sha256 = await compressSnapshot(copy.path, partial, copy.sha256, signal);
          signal?.throwIfAborted();
          try {
            linkSync(partial, path);
          } catch (error) {
            if (
              options.exclusive ||
              !(error instanceof Error) ||
              !("code" in error) ||
              error.code !== "EEXIST"
            )
              throw error;
            sha256 = await verifyExisting(signal);
          }
        } finally {
          rmSync(publication, { recursive: true, force: true });
        }
      }
      return {
        path,
        sha256,
        checkpoint: copy.checkpoint,
        ...(options.repository ? { repository: true } : {}),
      };
    };
    let pending: Promise<SnapshotReceipt> | undefined;
    return {
      publish: (signal?: AbortSignal) => (pending ??= publish(signal)),
      close: async () => {
        await pending?.catch(() => undefined);
        rmSync(workspace, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(workspace, { recursive: true, force: true });
    throw error;
  }
}

export async function publishSnapshot(
  vault: Vault,
  localDirectory: string,
  destinationDirectory: string,
  options: { exclusive?: boolean; repository?: boolean; signal?: AbortSignal | undefined } = {},
): Promise<SnapshotReceipt> {
  const prepared = prepareSnapshot(vault, localDirectory, destinationDirectory, options);
  try {
    return await prepared.publish(options.signal);
  } finally {
    await prepared.close();
  }
}

export async function restoreSnapshot(
  source: string,
  passphrase: string,
  destination: string,
  options: RestoreSnapshotOptions = {},
): Promise<SnapshotRestoreReceipt> {
  const path = restoreDestination(source, destination, options.sha256);
  const directory = mkdtempSync(join(dirname(path), ".restore-archive-"));
  try {
    const expanded = join(directory, "archive.plumavault");
    const { sourceSha256, sha256 } = await expandSnapshot(source, expanded);
    if (options.sha256 !== undefined && options.sha256 !== sourceSha256)
      throw new VaultError("integrity");
    const restored = await restoreImage(
      expanded,
      passphrase,
      path,
      { ...options, sha256 },
      { path: source, sha256: sourceSha256 },
    );
    return { ...restored, sourceSha256 };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function restoreDestination(source: string, destination: string, sha256?: string): string {
  const path = resolve(destination);
  if (
    !path.endsWith(".plumavault") ||
    existsSync(path) ||
    (sha256 !== undefined && !/^[0-9a-f]{64}$/u.test(sha256))
  )
    throw new VaultError("input");
  for (const suffix of ["-wal", "-shm", "-journal"])
    if (existsSync(source + suffix) || existsSync(path + suffix)) throw new VaultError("input");
  return path;
}

export function restoreVerifiedSnapshot(
  source: string,
  passphrase: string,
  destination: string,
  options: RestoreSnapshotOptions = {},
): Promise<SnapshotRestoreReceipt> {
  return restoreImage(source, passphrase, destination, options);
}

async function restoreImage(
  source: string,
  passphrase: string,
  destination: string,
  options: RestoreSnapshotOptions,
  archive?: { path: string; sha256: string },
): Promise<SnapshotRestoreReceipt> {
  const path = restoreDestination(source, destination, options.sha256);
  const sourceSha256 = streamClosedFile(source);
  if (options.sha256 !== undefined && options.sha256 !== sourceSha256)
    throw new VaultError("integrity");
  const original = await openVault(source, passphrase, {
    readonly: true,
    checkpoint: options.checkpoint,
  });
  let workspace: string | undefined;
  try {
    const manifest = original.verifySnapshot();
    await options.validate?.(original);
    workspace = mkdtempSync(join(dirname(path), ".restore-"));
    const copy = original.createVerifiedCopy(workspace, {
      snapshot: true,
      expectedSnapshotHash: manifest.contentHash,
    });
    if (
      streamClosedFile(source) !== sourceSha256 ||
      (archive && streamClosedFile(archive.path) !== archive.sha256)
    )
      throw new VaultError("conflict");
    linkSync(copy.path, path);
    return { path, sha256: copy.sha256, checkpoint: copy.checkpoint, sourceSha256 };
  } finally {
    try {
      original.close();
    } finally {
      if (workspace) rmSync(workspace, { recursive: true, force: true });
    }
  }
}
