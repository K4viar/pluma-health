import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  completionBudgetsMs,
  evaluateScenarioGate,
  feedbackBudgetsMs,
  measureVaultStorageFootprint,
  percentile,
} from "./budgets";
import { completionActions, feedbackActions } from "./interactions";
import { summarize } from "./ui";

test("the per-interaction 50 ms gate uses the nearest rank for p50 and p95 and requires all twenty samples", () => {
  const atLimit = [800, ...Array<number>(18).fill(16), 50];
  expect(summarize(atLimit, 50)).toMatchObject({ p50Ms: 16, p95Ms: 50, passed: true });
  expect(summarize([800, ...Array<number>(18).fill(16), 51], 50)).toMatchObject({
    p50Ms: 16,
    p95Ms: 51,
    passed: false,
  });
  expect(summarize(atLimit.slice(1), 50).passed).toBe(false);
  expect(summarize(Array<number>(20).fill(350), null).passed).toBe(true);
  const spread = Array.from({ length: 20 }, (_, i) => (i + 1) * 10);
  expect(percentile(spread, 0.5)).toBe(100);
  expect(percentile(spread, 0.95)).toBe(190);
});

test("budgets define finite positive limits for every feedback and completion action", () => {
  for (const action of feedbackActions) {
    expect(feedbackBudgetsMs[action]).toBe(50);
  }
  for (const clients of [1, 5] as const) {
    const completion = completionBudgetsMs(clients);
    for (const action of completionActions) {
      expect(typeof completion[action]).toBe("number");
      expect(Number.isFinite(completion[action])).toBe(true);
      expect(completion[action]).toBeGreaterThan(0);
    }
  }
});

test("scenario gate fails when completion exceeds its budget even if every feedback metric is <= 50 ms", () => {
  const feedback = Object.fromEntries(
    feedbackActions.map((action) => [action, summarize(Array<number>(20).fill(12), 50)]),
  );
  const budgets = completionBudgetsMs(5);
  const completion = Object.fromEntries(
    completionActions.map((action) => [
      action,
      summarize(Array<number>(20).fill(action === "searchResult" ? 1_500 : 100), budgets[action]),
    ]),
  );
  expect(Object.values(feedback).every((metric) => metric.passed)).toBe(true);
  expect(evaluateScenarioGate({ feedback, completion, errors: [] })).toEqual({
    passed: false,
    failedFeedback: [],
    failedCompletion: ["searchResult"],
    errorCount: 0,
  });
  expect(
    evaluateScenarioGate({
      feedback,
      completion: { searchResult: summarize(Array<number>(20).fill(120), null) },
      errors: [],
    }).passed,
  ).toBe(false);
});

test("measureVaultStorageFootprint sums sqlite, wal, shm, blobs directory, and ephemeral audio siblings", () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-storage-footprint-"));
  try {
    const vaultPath = join(dir, "clinic.plumavault");
    writeFileSync(vaultPath, Buffer.alloc(100));
    writeFileSync(vaultPath + "-wal", Buffer.alloc(40));
    writeFileSync(vaultPath + "-shm", Buffer.alloc(8));
    mkdirSync(join(vaultPath + ".blobs", "nested"), { recursive: true });
    writeFileSync(join(vaultPath + ".blobs", "a.bin"), Buffer.alloc(20));
    writeFileSync(join(vaultPath + ".blobs", "nested", "b.bin"), Buffer.alloc(15));
    writeFileSync(vaultPath + ".vault-id.blob-id.audio", Buffer.alloc(17));
    expect(measureVaultStorageFootprint(vaultPath)).toEqual({
      sqliteBytes: 100,
      walBytes: 40,
      shmBytes: 8,
      blobsBytes: 52,
      totalBytes: 200,
    });
    expect(measureVaultStorageFootprint(join(dir, "missing.plumavault"))).toEqual({
      sqliteBytes: 0,
      walBytes: 0,
      shmBytes: 0,
      blobsBytes: 0,
      totalBytes: 0,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
