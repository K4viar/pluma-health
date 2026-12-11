import { existsSync, lstatSync, readdirSync, realpathSync, readFileSync } from "node:fs";
import { lstat, readdir, rm, open, rmdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { storageFolderName } from "@pluma/shared/local-storage";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface StorageLayout {
  appData: string;
  dataHome: string;
  platform: NodeJS.Platform;
}

export function selectProfile(layout: StorageLayout): string {
  return join(layout.appData, storageFolderName(layout.platform));
}

export const cleanupCategories = ["ai", "cache", "settings", "backups", "clinical"] as const;
export type CleanupCategory = (typeof cleanupCategories)[number];

export function parseCleanupSelection(value: unknown): CleanupCategory[] | undefined {
  if (
    !Array.isArray(value) ||
    value.some((item: unknown) => !cleanupCategories.some((category) => category === item))
  )
    return undefined;
  return cleanupCategories.filter((item) => value.includes(item));
}

function cleanupGroups(layout: StorageLayout) {
  const profile = selectProfile(layout);
  const dataRoot = join(layout.dataHome, storageFolderName(layout.platform));
  const managed = layout.platform === "win32" ? join(dataRoot, "data") : join(profile, "resources");
  const registry = join(profile, "local-resources.json");
  const checkedRegistry = verifiedTarget(registry, [layout.appData, layout.dataHome]);
  const saved: unknown = checkedRegistry ? JSON.parse(readFileSync(checkedRegistry, "utf8")) : null;
  if (
    saved !== null &&
    (typeof saved !== "object" ||
      !("directory" in saved) ||
      typeof saved.directory !== "string" ||
      !isAbsolute(saved.directory))
  )
    throw new Error(
      "Registro dos recursos locais inválido. Preserve os dados e repare a configuração.",
    );
  const directory =
    saved &&
    typeof saved === "object" &&
    "directory" in saved &&
    typeof saved.directory === "string"
      ? resolve(saved.directory)
      : managed;
  const custom = relative(managed, directory) !== "" ? directory : undefined;
  const config = cleanupConfig(layout);
  const standardBackups = [join(profile, "snapshots"), join(dataRoot, "snapshots")];
  const customPaths = [
    [config.snapshotDirectory, standardBackups],
    [config.localAiDirectory, [join(dataRoot, "local-ai")]],
    [config.nemotronDirectory, [join(dataRoot, "nemotron")]],
  ] as const;
  const protectedPaths = custom ? [registry, custom, join(profile, "strata")] : [];
  for (const [path, standard] of customPaths)
    if (
      typeof path === "string" &&
      isAbsolute(path) &&
      !standard.some((item) => relative(item, path) === "")
    )
      protectedPaths.push(resolve(path));
  return {
    roots: [...new Set([profile, dataRoot])],
    protectedPaths,
    ai: [
      join(managed, "models"),
      join(managed, "runtimes"),
      join(dataRoot, "local-ai"),
      join(dataRoot, "nemotron"),
      ...(!custom ? [registry, join(profile, "strata")] : []),
    ],
    cache: [
      join(managed, ".uv-cache"),
      join(managed, ".downloads"),
      ...["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache"].map((name) =>
        join(profile, name),
      ),
    ],
    settings: [join(profile, "desktop-config.json"), join(profile, "window-state.json")],
    backups: [...new Set(standardBackups)],
  };
}

function cleanupConfig(layout: StorageLayout) {
  const path = verifiedTarget(join(selectProfile(layout), "desktop-config.json"), [
    layout.appData,
    layout.dataHome,
  ]);
  const value: unknown = path ? JSON.parse(readFileSync(path, "utf8")) : {};
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Configuração desktop inválida.");
  return {
    vaultPath: "vaultPath" in value ? value.vaultPath : undefined,
    snapshotDirectory: "snapshotDirectory" in value ? value.snapshotDirectory : undefined,
    localAiDirectory: "localAiDirectory" in value ? value.localAiDirectory : undefined,
    nemotronDirectory: "nemotronDirectory" in value ? value.nemotronDirectory : undefined,
  };
}

function containsPath(parent: string, child: string): boolean {
  const suffix = relative(parent, child);
  return suffix !== "" && !isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(".." + sep);
}

// Partition the two owned roots without traversing excluded or redirected paths.
function cleanupTargets(layout: StorageLayout, selection: readonly CleanupCategory[]) {
  const groups = cleanupGroups(layout);
  const bases = [layout.appData, layout.dataHome];
  const excluded = [
    ...groups.protectedPaths,
    ...(["ai", "cache", "settings", "backups"] as const)
      .filter((item) => !selection.includes(item))
      .flatMap((item) => groups[item]),
  ];
  const targets: { path: string; kind: "clinical" | "backups" | "safe" }[] = [];
  if (selection.includes("clinical")) {
    function visit(path: string) {
      if (excluded.some((child) => relative(path, child) === "" || containsPath(child, path)))
        return;
      const checked = verifiedTarget(path, bases);
      if (!checked) return;
      if (excluded.some((child) => containsPath(path, child))) {
        if (!lstatSync(path).isDirectory()) throw new Error("Pasta inválida: " + path);
        for (const entry of readdirSync(path)) visit(join(path, entry));
      } else {
        targets.push({ path, kind: "clinical" });
      }
    }
    for (const root of groups.roots) visit(root);
  } else {
    for (const item of selection) {
      if (item !== "clinical")
        for (const path of groups[item])
          if (
            !groups.protectedPaths.some(
              (protectedPath) =>
                relative(path, protectedPath) === "" ||
                containsPath(path, protectedPath) ||
                containsPath(protectedPath, path),
            )
          )
            targets.push({ path, kind: item === "backups" ? "backups" : "safe" });
    }
  }
  return targets;
}
// Never follow a redirected root or a symbolic-link/junction ancestor. Node's rm
// removes nested symbolic links themselves rather than their targets.
function verifiedTarget(path: string, bases: readonly string[]): string | undefined {
  const target = resolve(path);
  const base = bases
    .map((item) => resolve(item))
    .find((item) => {
      const suffix = relative(item, target);
      return suffix !== "" && !isAbsolute(suffix) && !suffix.startsWith("..");
    });
  if (!base) throw new Error("Diretório fora das pastas autorizadas: " + target);
  if (!existsSync(base)) return undefined;
  const canonicalBase = realpathSync(base);
  let cursor = base;
  for (const part of relative(base, target).split(/[\\/]/u)) {
    cursor = join(cursor, part);
    try {
      const entry = lstatSync(cursor);
      if (
        entry.isSymbolicLink() ||
        (!entry.isDirectory() && (cursor !== target || !entry.isFile()))
      )
        throw new Error("Pasta redirecionada ou inválida: " + cursor);
      if (realpathSync(cursor) !== join(canonicalBase, relative(base, cursor)))
        throw new Error("Pasta redirecionada: " + cursor);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }
  return target;
}

type LinkEstimate = { bytes: number; count: number; total: number };
type CleanupEstimate = { bytes: number; links: Map<string, LinkEstimate> };

async function verifyInactiveVaults(
  path: string,
  kind: "clinical" | "backups" | "safe",
  locks: Set<string>,
  signal?: AbortSignal,
  estimate?: CleanupEstimate,
): Promise<void> {
  signal?.throwIfAborted();
  const entry = await lstat(path, { bigint: true });
  if (entry.isSymbolicLink()) return;
  if (entry.isDirectory()) {
    for (const child of await readdir(path))
      // eslint-disable-next-line no-await-in-loop -- bound open file descriptors during a recursive scan
      await verifyInactiveVaults(join(path, child), kind, locks, signal, estimate);
    return;
  }
  const name = basename(path);
  if (
    (kind === "safe" &&
      /(?:\.pluma(?:vault|checkpoint|delta)(?:$|[.-])|^vault\.meta\.json$)/iu.test(name)) ||
    (kind === "backups" && /(?:\.plumavault\.lock$|^vault\.meta\.json$)/iu.test(name))
  )
    throw new Error("A pasta contém dados clínicos; nenhum arquivo será removido: " + path);
  if (entry.isFile() && name.toLowerCase().endsWith(".lock")) {
    const handle = await open(path, "r");
    try {
      const header = Buffer.alloc(72);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (
        /\.plumavault\.lock$/iu.test(name) ||
        (bytesRead === 72 &&
          header.subarray(0, 16).toString() === "SQLite format 3\0" &&
          header.readUInt32BE(68) === 1346719820)
      )
        locks.add(path);
    } finally {
      await handle.close();
    }
  }
  if (kind !== "clinical" && locks.has(path)) throw new Error("Cofre clínico encontrado: " + path);
  if (!estimate || !entry.isFile()) return;
  if (entry.nlink <= 1n) {
    estimate.bytes += Number(entry.size);
  } else if (entry.ino !== 0n) {
    const key = String(entry.dev) + ":" + String(entry.ino);
    const previous = estimate.links.get(key);
    if (previous) previous.count++;
    else
      estimate.links.set(key, { bytes: Number(entry.size), count: 1, total: Number(entry.nlink) });
  }
}

async function scanCleanup(
  layout: StorageLayout,
  selection: readonly CleanupCategory[],
  signal?: AbortSignal,
) {
  const estimate: CleanupEstimate = { bytes: 0, links: new Map() };
  for (const { path, kind } of cleanupTargets(layout, selection)) {
    const target = verifiedTarget(path, [layout.appData, layout.dataHome]);
    // eslint-disable-next-line no-await-in-loop -- avoid competing recursive filesystem walks
    if (target) await verifyInactiveVaults(target, kind, new Set(), signal, estimate);
  }
  return estimate;
}

function combineEstimates(estimates: readonly CleanupEstimate[]): number {
  let bytes = 0;
  const links = new Map<string, LinkEstimate>();
  for (const estimate of estimates) {
    bytes += estimate.bytes;
    for (const [key, link] of estimate.links) {
      const previous = links.get(key);
      if (previous) previous.count += link.count;
      else links.set(key, { ...link });
    }
  }
  for (const link of links.values()) {
    if (link.count === link.total) bytes += link.bytes;
  }
  return bytes;
}

export async function estimateCleanup(
  layout: StorageLayout,
  selection: readonly CleanupCategory[],
  signal?: AbortSignal,
) {
  return combineEstimates([await scanCleanup(layout, selection, signal)]);
}

// Each category is scanned once. Combined selections cannot sum individual
// estimates: a file shared between a runtime and its cache is freed only when
// its last hardlink is removed, including links outside the managed roots.
export async function estimateCleanupOptions(layout: StorageLayout, signal?: AbortSignal) {
  const estimates: (CleanupEstimate | null)[] = [];
  for (const category of cleanupCategories) {
    signal?.throwIfAborted();
    // eslint-disable-next-line no-await-in-loop -- bound filesystem scans to one category at a time
    estimates.push(await scanCleanup(layout, [category], signal).catch(() => null));
  }
  signal?.throwIfAborted();
  return Array.from({ length: 2 ** cleanupCategories.length }, (_unused, mask) => {
    const selected = estimates.filter((_, index) => Boolean(mask & (1 << index)));
    return selected.every((entry) => entry !== null) ? combineEstimates(selected) : null;
  });
}

export async function cleanLocalData(
  layout: StorageLayout,
  selection: readonly CleanupCategory[],
  progress?: (completed: number, total: number) => void,
) {
  const removed: string[] = [];
  const failed: string[] = [];
  const targets: string[] = [];
  const locks = new Set<string>();
  const leases: DatabaseSync[] = [];
  try {
    if (!selection.length) return { removed, failed };
    const configured = cleanupConfig(layout);
    const vault =
      "vaultPath" in configured && typeof configured.vaultPath === "string"
        ? configured.vaultPath
        : undefined;
    for (const { path, kind } of cleanupTargets(layout, selection)) {
      const target = verifiedTarget(path, [layout.appData, layout.dataHome]);
      if (!target) continue;
      if (
        vault &&
        isAbsolute(vault) &&
        (relative(target, vault) === "" || containsPath(target, vault))
      ) {
        if (kind !== "clinical") throw new Error("Cofre configurado encontrado: " + vault);
        const lock = verifiedTarget(vault + ".lock", [layout.appData, layout.dataHome]);
        if (lock) locks.add(lock);
      }
      // eslint-disable-next-line no-await-in-loop -- finish each safety scan before the next target
      await verifyInactiveVaults(target, kind, locks);
      targets.push(target);
    }
    // The server uses an exclusive SQLite transaction on its lease file.
    for (const path of locks) {
      const db = new DatabaseSync(path, { open: true, timeout: 0 });
      leases.push(db);
      db.exec(
        "PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE",
      );
    }
  } catch (error) {
    failed.push(error instanceof Error ? error.message : String(error));
  }
  // Fail closed before deleting anything if a target is redirected, busy or
  // unexpectedly contains clinical data in nonclinical cleanup.
  async function removeExceptLocks(path: string): Promise<void> {
    if (
      locks.has(path) ||
      [...locks].some((lock) =>
        ["-journal", "-wal", "-shm"].some((suffix) => path === lock + suffix),
      )
    )
      return;
    if ([...locks].some((lock) => containsPath(path, lock))) {
      for (const child of await readdir(path))
        // eslint-disable-next-line no-await-in-loop -- delete sequentially while holding the vault lease
        await removeExceptLocks(join(path, child));
      return;
    }
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
  if (!failed.length)
    for (const [index, target] of targets.entries()) {
      try {
        // eslint-disable-next-line no-await-in-loop -- keep filesystem load bounded and report progress in order
        await removeExceptLocks(target);
        removed.push(target);
        progress?.(index + 1, targets.length);
      } catch (error) {
        failed.push(target + ": " + (error instanceof Error ? error.message : String(error)));
      }
    }
  for (const db of leases) db.close();
  if (!failed.length) {
    for (const path of locks) {
      // All vault contents have been deleted before releasing the lease.
      try {
        for (const suffix of ["-journal", "-wal", "-shm", ""])
          // eslint-disable-next-line no-await-in-loop -- remove lease sidecars before the lock file
          await rm(path + suffix, { force: true });
      } catch (error) {
        failed.push(String(error));
      }
    }
    for (const target of targets)
      if ([...locks].some((lock) => containsPath(target, lock))) {
        // Remove empty ancestors only; never recursively delete after releasing the lease.
        const parents = new Set<string>();
        for (const lock of locks)
          for (
            let parent = resolve(lock, "..");
            parent === target || containsPath(target, parent);
            parent = resolve(parent, "..")
          )
            parents.add(parent);
        for (const parent of [...parents].toSorted((a, b) => b.length - a.length))
          // eslint-disable-next-line no-await-in-loop -- remove child directories before their parents
          await rmdir(parent).catch(() => {});
      }
  }
  return { removed, failed };
}
