import { existsSync, lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { storageFolderName } from "@medsuite/shared/local-storage";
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
  return {
    roots: [...new Set([profile, dataRoot])],
    ai: [
      join(managed, "models"),
      join(managed, "runtimes"),
      join(dataRoot, "local-ai"),
      join(dataRoot, "nemotron"),
    ],
    cache: [
      join(managed, ".uv-cache"),
      join(managed, ".downloads"),
      ...["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache"].map((name) =>
        join(profile, name),
      ),
    ],
    settings: [join(profile, "desktop-config.json"), join(profile, "window-state.json")],
    backups: [...new Set([join(profile, "snapshots"), join(dataRoot, "snapshots")])],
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
  const excluded = (["ai", "cache", "settings", "backups"] as const)
    .filter((item) => !selection.includes(item))
    .flatMap((item) => groups[item]);
  const targets: { path: string; kind: "clinical" | "backups" | "safe" }[] = [];
  if (selection.includes("clinical")) {
    function visit(path: string) {
      if (excluded.some((child) => relative(path, child) === "")) return;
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

function verifyInactiveVaults(path: string, kind: "clinical" | "backups" | "safe"): void {
  const entry = lstatSync(path);
  if (entry.isSymbolicLink()) return;
  if (entry.isDirectory()) {
    for (const child of readdirSync(path)) verifyInactiveVaults(join(path, child), kind);
    return;
  }
  const name = basename(path);
  if (
    (kind === "safe" && /(?:\.pepvault(?:$|[.-])|^vault\.meta\.json$)/iu.test(name)) ||
    (kind === "backups" && /(?:\.pepvault\.lock$|^vault\.meta\.json$)/iu.test(name))
  )
    throw new Error("A pasta contém dados clínicos; nenhum arquivo será removido: " + path);
  if (kind === "clinical" && path.endsWith(".pepvault.lock")) {
    const db = new DatabaseSync(path, { open: true, timeout: 0 });
    try {
      db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE; ROLLBACK");
    } finally {
      db.close();
    }
  }
}

export function cleanLocalData(layout: StorageLayout, selection: readonly CleanupCategory[]) {
  const removed: string[] = [];
  const failed: string[] = [];
  const targets: string[] = [];
  try {
    for (const { path, kind } of cleanupTargets(layout, selection)) {
      const target = verifiedTarget(path, [layout.appData, layout.dataHome]);
      if (!target) continue;
      verifyInactiveVaults(target, kind);
      targets.push(target);
    }
  } catch (error) {
    failed.push(error instanceof Error ? error.message : String(error));
  }
  // Fail closed before deleting anything if a target is redirected, busy or
  // unexpectedly contains clinical data in nonclinical cleanup.
  if (failed.length) return { removed, failed };
  for (const target of targets) {
    try {
      rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      removed.push(target);
    } catch (error) {
      failed.push(target + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return { removed, failed };
}
