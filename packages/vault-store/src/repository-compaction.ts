import {
  constants,
  copyFileSync,
  closeSync,
  fsyncSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { expandSnapshot } from "./backup-format";
import { isRepositoryManifest, replicateRepositoryImage } from "./backup-repository";
import { VaultError } from "./format";
import { openVaultWithMasterKey, type Vault } from "./vault";

function inside(parent: string, child: string) {
  const rel = relative(parent, child);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\"))
  );
}

/** Copy every retained recovery point into a new, compact repository. The old
 * repository is never changed: a failed or interrupted operation cannot remove
 * shared objects that a backup, reader or offline replica might still need. */
export async function compactRecoveryRepository(
  vault: Vault,
  source: string,
  destination: string,
  signal?: AbortSignal,
) {
  const from = realpathSync(source);
  const to = join(realpathSync(dirname(resolve(destination))), basename(resolve(destination)));
  if (
    !lstatSync(from).isDirectory() ||
    existsSync(join(from, ".pluma-compaction-incomplete")) ||
    inside(from, to) ||
    inside(to, from) ||
    inside(from, vault.path) ||
    inside(to, vault.path)
  )
    throw new VaultError("input");
  const list = () =>
    readdirSync(from, { withFileTypes: true })
      .flatMap((entry) => {
        if (!entry.name.endsWith(".plumavault")) return [];
        if (
          !entry.isFile() ||
          !entry.name.startsWith(vault.vaultId + "-g") ||
          !/-g\d+-[0-9a-f]{64}\.plumavault$/u.test(entry.name)
        )
          throw new VaultError("integrity");
        return [entry.name];
      })
      .toSorted();
  const names = list();
  if (!names.length) throw new VaultError("input");
  // A new destination is mandatory; do not merge into or overwrite existing backups.
  mkdirSync(to, { mode: 0o700 });
  const marker = join(to, ".pluma-compaction-incomplete");
  writeFileSync(marker, "Do not use until verified compaction completes.\n", {
    flag: "wx",
    mode: 0o600,
  });
  const workspace = mkdtempSync(join(to, ".compaction-check-"));
  try {
    const receipts = await vault.withMasterKey(async (key) => {
      const results: { fileName: string; sha256: string; repository: boolean }[] = [];
      const verify = async (file: string, temporary: string) => {
        const expanded = await expandSnapshot(file, temporary, { signal });
        const candidate = openVaultWithMasterKey(temporary, key, { readonly: true });
        try {
          if (candidate.vaultId !== vault.vaultId) throw new VaultError("integrity");
          candidate.verifySnapshot();
          const checkpoint = candidate.verify().checkpoint;
          vault.verifyCheckpoint(checkpoint);
          if (!basename(file).startsWith(vault.vaultId + "-g" + checkpoint.throughGlobalSeq + "-"))
            throw new VaultError("integrity");
          return expanded.sourceSha256;
        } finally {
          candidate.close();
        }
      };
      for (const [index, fileName] of names.entries()) {
        signal?.throwIfAborted();
        const original = join(from, fileName),
          target = join(to, fileName);
        const repository = isRepositoryManifest(original);
        const a = join(workspace, index + "-source.plumavault"),
          b = join(workspace, index + "-target.plumavault");
        // eslint-disable-next-line no-await-in-loop -- Verify each complete recovery point independently and bound scratch usage.
        const sha256 = await verify(original, a);
        if (repository) {
          // eslint-disable-next-line no-await-in-loop -- Publish only verified manifests and the reachable encrypted objects.
          await replicateRepositoryImage(original, target, sha256, signal);
        } else {
          copyFileSync(original, target, constants.COPYFILE_EXCL);
          const fd = openSync(target, "r+");
          try {
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        }
        // eslint-disable-next-line no-await-in-loop -- Reauthenticate each copied version before declaring success.
        if ((await verify(target, b)) !== sha256) throw new VaultError("integrity");
        rmSync(a);
        rmSync(b);
        results.push({ fileName, sha256, repository });
      }
      if (JSON.stringify(list()) !== JSON.stringify(names)) throw new VaultError("conflict");
      return results;
    });
    signal?.throwIfAborted();
    rmSync(marker);
    return { source: from, destination: to, receipts };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}
