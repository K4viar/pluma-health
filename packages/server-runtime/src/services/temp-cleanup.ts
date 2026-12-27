import { lstatSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const orphanTempPrefix = /^(?:pluma-audio-|pluma-native-backup-|pluma-restore-input-)/u;
const ownerPidInName = /^(?:pluma-audio-|pluma-native-backup-|pluma-restore-input-)p(\d+)-/u;

export interface TempCleanupOptions {
  readonly parentDirectory?: string;
  readonly maxAgeMs?: number;
  readonly now?: number;
}

export interface TempCleanupReport {
  readonly scanned: number;
  readonly removed: number;
  readonly skipped: number;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ESRCH") {
      return false;
    }
    // EPERM means the process exists under another privilege context; preserve conservatively.
    return true;
  }
}

function parseOwnerPid(name: string): number | null {
  const match = ownerPidInName.exec(name);
  if (!match?.[1]) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function latestEntryMtimeMs(directory: string, initialMtimeMs: number, depth = 0): number {
  if (depth > 4) return initialMtimeMs;
  let latest = initialMtimeMs;
  let children: string[];
  try {
    children = readdirSync(directory);
  } catch {
    return latest;
  }
  for (const child of children) {
    const path = join(directory, child);
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      if (stat.mtimeMs > latest) latest = stat.mtimeMs;
      if (stat.isDirectory()) {
        latest = Math.max(latest, latestEntryMtimeMs(path, latest, depth + 1));
      }
    } catch {
      /* Preserve conservatively if an entry cannot be inspected. */
      return Number.POSITIVE_INFINITY;
    }
  }
  return latest;
}

export function cleanupOrphanedTempDirs({
  parentDirectory = tmpdir(),
  maxAgeMs = 60 * 60 * 1000,
  now = Date.now(),
}: TempCleanupOptions = {}): TempCleanupReport {
  let entries: string[];
  try {
    entries = readdirSync(parentDirectory);
  } catch {
    return { scanned: 0, removed: 0, skipped: 0 };
  }
  const cutoff = now - maxAgeMs;
  let scanned = 0;
  let removed = 0;
  let skipped = 0;
  for (const name of entries) {
    if (!orphanTempPrefix.test(name)) continue;
    scanned += 1;
    const target = join(parentDirectory, name);
    try {
      const info = lstatSync(target);
      if (
        info.isSymbolicLink() ||
        !info.isDirectory() ||
        (process.getuid && info.uid !== process.getuid())
      ) {
        skipped += 1;
        continue;
      }
      const ownerPid = parseOwnerPid(name);
      if (ownerPid !== null) {
        if (isProcessAlive(ownerPid)) {
          skipped += 1;
          continue;
        }
      } else if (latestEntryMtimeMs(target, info.mtimeMs) > cutoff) {
        skipped += 1;
        continue;
      }
      rmSync(target, { recursive: true, force: true });
      removed += 1;
    } catch {
      skipped += 1;
    }
  }
  return { scanned, removed, skipped };
}
