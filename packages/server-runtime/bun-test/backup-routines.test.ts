import { expect, test } from "bun:test";
import { Schema } from "effect";
import { NativeBackupPolicySchema, NativeJobSummarySchema } from "@pluma/contracts/vault-jobs";
import {
  backupDue,
  normalizeBackupDirectories,
  replicateBackup,
  requireBackupPublicationSupport,
  retainedSnapshotIds,
  successfulSnapshots,
} from "../src/services/backup-routines";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const policy = Schema.decodeUnknownSync(NativeBackupPolicySchema)({
  enabled: true,
  intervalMinutes: 60,
  intervalEnabled: false,
  dailyAt: "20:00",
  timezone: "America/Sao_Paulo",
  ownerUserId: crypto.randomUUID(),
  ownerName: "Synthetic",
  directory: "/test/snapshots",
  updatedAt: "2026-12-01T00:00:00.000Z",
});
function job(at: string, sequence: number, automatic = true) {
  const id = crypto.randomUUID();
  return Schema.decodeUnknownSync(NativeJobSummarySchema)({
    id,
    type: "vault.snapshot.create",
    status: "succeeded",
    createdAt: at,
    startedAt: at,
    completedAt: at,
    progress: null,
    result: {
      type: "snapshot",
      artifactId: id,
      fileName: id + "-g" + sequence + "-" + "a".repeat(64) + ".plumavault",
      sha256: "a".repeat(64),
      automatic,
      checkpoint: {
        version: 2,
        vaultId: crypto.randomUUID(),
        checkpointId: crypto.randomUUID(),
        throughGlobalSeq: sequence,
        merkleRoot: "A".repeat(43),
        signerDeviceId: crypto.randomUUID(),
        signature: "A".repeat(4412),
      },
    },
  });
}

test("daily schedule respects local time, missed days, and coalesces covered triggers", () => {
  const last = job("2026-12-04T23:01:00.000Z", 10);
  const due = (at: string, jobs = [last]) =>
    backupDue({
      policy,
      jobs,
      consultationSequence: 10,
      changeSequence: 10,
      now: Date.parse(at),
      trigger: "tick",
    });
  expect(due("2026-12-05T22:59:00.000Z")).toBe(false);
  expect(due("2026-12-05T23:00:00.000Z")).toBe(true);
  expect(due("2026-12-06T12:00:00.000Z")).toBe(true);
  expect(due("2026-12-05T23:00:00.000Z", [job("2026-12-05T23:00:00.000Z", 11)])).toBe(false);
});

test("retention keeps recent, manual, and representative daily weekly monthly versions", () => {
  const recent = job("2026-12-05T20:00:00.000Z", 9);
  const olderSameDay = job("2026-12-05T08:00:00.000Z", 8);
  const previousDay = job("2026-12-04T20:00:00.000Z", 7);
  const redundant = job("2026-12-03T20:00:00.000Z", 6);
  const manual = job("2026-10-01T20:00:00.000Z", 5, false);
  const keep = retainedSnapshotIds(
    successfulSnapshots([recent, olderSameDay, previousDay, redundant, manual]),
    { daily: 2, weekly: 1, monthly: 1 },
    Date.parse("2026-12-05T21:00:00.000Z"),
  );
  expect(keep.has(recent.id)).toBe(true);
  expect(keep.has(olderSameDay.id)).toBe(true);
  expect(keep.has(previousDay.id)).toBe(true);
  expect(keep.has(redundant.id)).toBe(false);
  expect(keep.has(manual.id)).toBe(true);
});

test("replication verifies bytes, retries idempotently and refuses conflicting files", async () => {
  const root = mkdtempSync(join(tmpdir(), "pluma-backup-routines-"));
  try {
    const sourceDir = join(root, "source"),
      dest = join(root, "mirror");
    mkdirSync(sourceDir);
    mkdirSync(dest);
    const source = join(sourceDir, "synthetic.plumavault"),
      target = join(dest, "synthetic.plumavault");
    const bytes = Buffer.from("synthetic encrypted artifact");
    writeFileSync(source, bytes);
    const hash = createHash("sha256").update(bytes).digest("hex");
    await replicateBackup(source, dest, hash);
    expect(readFileSync(target)).toEqual(bytes);
    await replicateBackup(source, dest, hash);
    writeFileSync(target, "conflict");
    await expect(replicateBackup(source, dest, hash)).rejects.toThrow();
    expect(readFileSync(target, "utf8")).toBe("conflict");
    expect(() =>
      normalizeBackupDirectories(sourceDir, [sourceDir], join(root, "clinic.plumavault")),
    ).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("concurrent conflicting mirror publications cannot overwrite one another", async () => {
  const root = mkdtempSync(join(tmpdir(), "pluma-backup-race-"));
  try {
    const destination = join(root, "mirror");
    mkdirSync(destination);
    requireBackupPublicationSupport(destination);
    const sources = ["one", "two"].map((name) => {
      const dir = join(root, name);
      mkdirSync(dir);
      const path = join(dir, "synthetic.plumavault");
      writeFileSync(path, name);
      return { path, sha256: createHash("sha256").update(name).digest("hex"), name };
    });
    const results = await Promise.allSettled(
      sources.map((source) => replicateBackup(source.path, destination, source.sha256)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const winner = sources[results.findIndex((r) => r.status === "fulfilled")]!;
    expect(readFileSync(join(destination, "synthetic.plumavault"), "utf8")).toBe(winner.name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
