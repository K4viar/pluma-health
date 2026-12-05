import { linkSync, lstatSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { VaultLifecycleError } from "@medsuite/contracts/vault";
import type { acquireVaultLease } from "@medsuite/vault-store";
import { readVaultMeta, syncDirectory, writeVaultMetaAtomic, type VaultMeta } from "./meta-store";

type VaultLease = ReturnType<typeof acquireVaultLease>;
const suffixes = ["", "-wal", "-shm", "-journal"];
const entry = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const stagedPath = (path: string, id: string) => path + ".create-" + id + ".pepvault";

function finishCreation(path: string, id: string, committed: boolean) {
  const staged = stagedPath(path, id);
  if (!committed) {
    const source = entry(staged),
      target = entry(path);
    if (
      source?.isFile() &&
      target?.isFile() &&
      source.dev === target.dev &&
      source.ino === target.ino
    ) {
      rmSync(path);
      syncDirectory(dirname(path));
    }
  }
  for (const suffix of suffixes) rmSync(staged + suffix, { force: true });
  syncDirectory(dirname(path));
  rmSync(path + ".create-journal");
  syncDirectory(dirname(path));
}

export function recoverVaultCreation(lease: VaultLease, metaPath: string): VaultMeta | null {
  const path = lease.path;
  const pending = readVaultMeta(path + ".create-journal");
  if (!pending) return null;
  const committed =
    entry(path)?.isFile() === true && readVaultMeta(metaPath)?.vaultId === pending.vaultId;
  finishCreation(path, pending.vaultId, committed);
  return committed ? null : pending;
}

export async function publishVaultCreation<A>(
  lease: VaultLease,
  metaPath: string,
  meta: VaultMeta,
  initialize: (
    staged: string,
  ) => Promise<{ publicProfiles: VaultMeta["publicProfiles"]; prepared: A }>,
): Promise<A> {
  const path = lease.path;
  const staged = stagedPath(path, meta.vaultId);
  if (
    !path.endsWith(".pepvault") ||
    entry(metaPath) ||
    suffixes.some((suffix) => entry(path + suffix) || entry(staged + suffix))
  )
    throw new VaultLifecycleError({
      code: "unavailable",
      message: "Já existem arquivos do cofre neste caminho.",
    });
  writeVaultMetaAtomic(path + ".create-journal", meta, { exclusive: true });
  let committed = false;
  try {
    const { publicProfiles, prepared } = await initialize(staged);
    syncDirectory(dirname(path));
    linkSync(staged, path);
    syncDirectory(dirname(path));
    writeVaultMetaAtomic(metaPath, { ...meta, publicProfiles }, { exclusive: true });
    committed = true;
    return prepared;
  } finally {
    finishCreation(path, meta.vaultId, committed);
  }
}
