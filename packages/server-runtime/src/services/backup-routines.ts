import { replicateClinicalArchiveAsync } from "./clinical-archive-work";
import {
  isClinicalArchive,
  isRepositoryManifest,
  replicateRepositoryImage,
} from "@medsuite/vault-store";
import type { NativeBackupPolicy, QueuedJobSummary } from "@medsuite/contracts/vault-jobs";
import { AppError } from "@medsuite/shared/errors";
import { createHash } from "node:crypto";
import {
  constants,
  createReadStream,
  existsSync,
  linkSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { copyFile, link, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

type SnapshotJob = QueuedJobSummary & {
  result: Extract<NonNullable<QueuedJobSummary["result"]>, { type: "snapshot" }>;
};
export function successfulSnapshots(jobs: readonly QueuedJobSummary[]): SnapshotJob[] {
  return jobs
    .filter(
      (job): job is SnapshotJob => job.status === "succeeded" && job.result?.type === "snapshot",
    )
    .toSorted(
      (a, b) =>
        (b.result.observedThroughGlobalSeq ?? b.result.checkpoint.throughGlobalSeq) -
          (a.result.observedThroughGlobalSeq ?? a.result.checkpoint.throughGlobalSeq) ||
        b.createdAt.localeCompare(a.createdAt),
    );
}

function localClock(timestamp: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(timestamp);
  const get = (key: string) => parts.find((part) => part.type === key)?.value;
  return (
    get("year") + "-" + get("month") + "-" + get("day") + "T" + get("hour") + ":" + get("minute")
  );
}

function dailyDue(now: number, last: number, dailyAt: string, timezone: string): boolean {
  const current = localClock(now, timezone);
  const today = current.slice(0, 10);
  const yesterday = new Date(Date.parse(today + "T00:00:00Z") - 86400000)
    .toISOString()
    .slice(0, 10);
  const boundary = (current >= today + "T" + dailyAt ? today : yesterday) + "T" + dailyAt;
  return last === 0 || localClock(last, timezone) < boundary;
}

export function archiveProfilesMatch(
  a: NativeBackupPolicy["clinicalArchive"],
  b: NativeBackupPolicy["clinicalArchive"],
): boolean {
  return !a || !b
    ? !a && !b
    : a.transcripts === b.transcripts && a.drafts === b.drafts && a.scheduling === b.scheduling;
}
export function backupDue(input: {
  policy: NativeBackupPolicy;
  jobs: readonly QueuedJobSummary[];
  consultationSequence: number;
  changeSequence: number;
  now: number;
  trigger: "tick" | "close" | "lock";
}): boolean {
  const { policy, jobs, now, trigger } = input;
  if (!policy.enabled || jobs.some((job) => job.status === "queued" || job.status === "running"))
    return false;
  const latest = successfulSnapshots(jobs).find(
    (job) =>
      archiveProfilesMatch(job.result.clinicalProfile, policy.clinicalArchive) &&
      Boolean(job.result.clinicalArchive) === Boolean(policy.clinicalArchive),
  );

  const sequence =
    latest?.result.observedThroughGlobalSeq ?? latest?.result.checkpoint.throughGlobalSeq ?? -1;
  const last = latest ? Date.parse(latest.completedAt ?? latest.createdAt) : 0;
  const lastAttempt = jobs[0];
  if (trigger === "close" || trigger === "lock")
    return Boolean(
      (trigger === "lock" ? policy.onLock : policy.onClose) && input.changeSequence > sequence,
    );
  if (
    lastAttempt?.status === "failed" &&
    now - Date.parse(lastAttempt.completedAt ?? lastAttempt.createdAt) < 60000
  )
    return false;
  return (
    (policy.afterConsultation && input.consultationSequence > Math.max(0, sequence)) ||
    (policy.dailyAt &&
      dailyDue(now, last, policy.dailyAt, policy.timezone ?? "America/Sao_Paulo")) ||
    (policy.intervalEnabled !== false && (!latest || now - last >= policy.intervalMinutes * 60000))
  );
}

function pathIdentity(item: string): string {
  return process.platform === "win32" ? item.toLowerCase() : item;
}

export function normalizeBackupDirectories(
  primary: string,
  mirrors: readonly string[],
  vault: string,
): { directory: string; mirrorDirectories: string[] } {
  const all = [primary, ...mirrors];
  if (
    all.some(
      (item) =>
        !isAbsolute(item) ||
        resolve(item) === dirname(resolve(vault)) ||
        resolve(item) === resolve(vault),
    )
  )
    throw new AppError(
      "Selecione pastas de backup absolutas, separadas da pasta ativa do cofre.",
      400,
    );
  const normalized = all.map((item) => resolve(item));
  if (new Set(normalized.map(pathIdentity)).size !== normalized.length)
    throw new AppError("As pastas de backup devem ser distintas.", 400);
  return { directory: normalized[0]!, mirrorDirectories: normalized.slice(1) };
}

// A missing removable destination may be configured before it is attached. Probe it
// again immediately before publication; never create a missing mirror mount.
export function requireBackupPublicationSupport(directory: string): void {
  if (!existsSync(directory)) return;
  if (existsSync(join(directory, ".pluma-compaction-incomplete")))
    throw new AppError(
      "A compactação desta pasta não foi concluída. Escolha uma pasta verificada.",
      400,
    );
  let staging: string | undefined;
  try {
    staging = mkdtempSync(join(directory, ".pluma-publication-probe-"));
    const source = join(staging, "source");
    writeFileSync(source, "probe", { mode: 0o600, flag: "wx" });
    linkSync(source, join(staging, "target"));
  } catch {
    throw new AppError(
      "A pasta de backup precisa permitir a publicação exclusiva por links físicos. Escolha um sistema de arquivos compatível.",
      400,
    );
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}

async function hashFile(path: string, signal?: AbortSignal) {
  const hash = createHash("sha256");
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!(await fd.stat()).isFile()) throw new Error("Arquivo inválido.");
    for await (const chunk of createReadStream(path, { fd: fd.fd, autoClose: false, signal }))
      hash.update(chunk);
  } finally {
    await fd.close();
  }
  return hash.digest("hex");
}

export async function replicateBackup(
  source: string,
  destination: string,
  sha256: string,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  // An external disk or mount must exist already; don't silently create its root.
  const parent = await stat(destination);
  if (!parent.isDirectory()) throw new Error("Destino de backup indisponível.");
  if ((await realpath(dirname(source))) === (await realpath(destination)))
    throw new Error("Destinos de backup coincidem.");
  requireBackupPublicationSupport(destination);
  const target = join(destination, basename(source));
  if (isClinicalArchive(source)) {
    await replicateClinicalArchiveAsync(source, target, sha256, signal);
    return;
  }
  if (isRepositoryManifest(source)) {
    await replicateRepositoryImage(source, target, sha256, signal);
    return;
  }
  const matches = async () => {
    try {
      return (await hashFile(target, signal)) === sha256;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
      throw error;
    }
  };
  if (await matches()) return;
  try {
    await stat(target);
    throw new Error("Já existe um arquivo diferente no destino.");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const staging = await mkdtemp(join(destination, ".pluma-backup-"));
  try {
    const partial = join(staging, "snapshot.partial");
    await copyFile(source, partial);
    const fd = await open(partial, "r+");
    try {
      await fd.sync();
    } finally {
      await fd.close();
    }
    if ((await hashFile(partial, signal)) !== sha256) throw new Error("Cópia divergente.");
    signal?.throwIfAborted();
    // Exclusive publication also protects against another writer arriving after the initial check.
    try {
      await link(partial, target);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      if (!(await matches()))
        throw new Error("Já existe um arquivo diferente no destino.", { cause: error });
    }
    if ((await hashFile(target, signal)) !== sha256)
      throw new Error("Cópia divergente após publicação.");
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export function retainedSnapshotIds(
  jobs: readonly SnapshotJob[],
  retention: NonNullable<NativeBackupPolicy["retention"]>,
  now: number,
): Set<string> {
  const keep = new Set<string>();
  const days = new Set<string>(),
    weeks = new Set<string>(),
    months = new Set<string>();
  for (const job of jobs.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const date = new Date(job.completedAt ?? job.createdAt);
    if (!job.result.automatic || now - date.getTime() < 86400000) keep.add(job.id);
    const day = date.toISOString().slice(0, 10);
    const monday = new Date(
      Date.parse(day + "T00:00:00Z") - ((date.getUTCDay() + 6) % 7) * 86400000,
    )
      .toISOString()
      .slice(0, 10);
    const month = day.slice(0, 7);
    for (const [bucket, key, count] of [
      [days, day, retention.daily],
      [weeks, monday, retention.weekly],
      [months, month, retention.monthly],
    ] as const) {
      if (!bucket.has(key) && bucket.size < count) {
        bucket.add(key);
        keep.add(job.id);
      }
    }
  }
  if (jobs[0]) keep.add(jobs[0].id);
  return keep;
}
