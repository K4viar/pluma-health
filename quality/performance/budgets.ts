import { lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  completionActions,
  feedbackActions,
  feedbackBudgetMs as defaultFeedbackBudgetMs,
} from "./interactions";

export type FeedbackAction = (typeof feedbackActions)[number];
export type CompletionAction = (typeof completionActions)[number];
export type ClientLoad = 1 | 5;

const feedbackBudgetMs = defaultFeedbackBudgetMs;

export const feedbackBudgetsMs: Readonly<Record<FeedbackAction, number>> = {
  openRegistration: feedbackBudgetMs,
  closeRegistration: feedbackBudgetMs,
  openPatientChart: feedbackBudgetMs,
  startEncounter: feedbackBudgetMs,
  selectConsultation: feedbackBudgetMs,
  selectRegistration: feedbackBudgetMs,
};

const singleClientCompletionBudgetsMs: Readonly<Record<CompletionAction, number>> = {
  searchResult: 500,
  searchHttp: 350,
  startEncounterEditor: 1_200,
  editorAcceptedText: 250,
  registrationReady: 500,
};

const fiveClientCompletionBudgetsMs: Readonly<Record<CompletionAction, number>> = {
  searchResult: 1_000,
  searchHttp: 750,
  startEncounterEditor: 2_000,
  editorAcceptedText: 500,
  registrationReady: 800,
};

export function completionBudgetsMs(
  clients: ClientLoad,
): Readonly<Record<CompletionAction, number>> {
  return clients === 5 ? fiveClientCompletionBudgetsMs : singleClientCompletionBudgetsMs;
}

export const unlockBudgetsMs = {
  firstOpenMaxMs: 5_000,
  sameClinicMaxMs: 5_000,
  p95Ms: 5_000,
} as const;

export function percentile(sorted: readonly number[], p: number): number | null {
  if (!sorted.length || !Number.isFinite(p) || p <= 0 || p > 1) return null;
  const index = Math.ceil(sorted.length * p) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, index))] ?? null;
}

export interface GateMetric {
  readonly passed: boolean;
  readonly budgetMs?: number | null;
}

export function evaluateScenarioGate({
  feedback,
  completion,
  errors,
}: {
  readonly feedback: Readonly<Record<string, GateMetric>>;
  readonly completion: Readonly<Record<string, GateMetric>>;
  readonly errors: readonly string[];
}): {
  readonly passed: boolean;
  readonly failedFeedback: readonly string[];
  readonly failedCompletion: readonly string[];
  readonly errorCount: number;
} {
  const validMetric = (metric: GateMetric) =>
    metric.passed &&
    (metric.budgetMs === undefined ||
      (metric.budgetMs !== null && Number.isFinite(metric.budgetMs) && metric.budgetMs > 0));
  const failedFeedback = Object.entries(feedback)
    .filter(([, metric]) => !validMetric(metric))
    .map(([name]) => name);
  const failedCompletion = Object.entries(completion)
    .filter(([, metric]) => !validMetric(metric))
    .map(([name]) => name);
  return {
    passed: errors.length === 0 && failedFeedback.length === 0 && failedCompletion.length === 0,
    failedFeedback,
    failedCompletion,
    errorCount: errors.length,
  };
}

export interface VaultStorageFootprint {
  readonly sqliteBytes: number;
  readonly walBytes: number;
  readonly shmBytes: number;
  readonly blobsBytes: number;
  readonly totalBytes: number;
}

function fileSize(path: string): number {
  try {
    const stat = lstatSync(path);
    return !stat.isSymbolicLink() && stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

function directorySize(path: string): number {
  let total = 0;
  let entries: string[];
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return 0;
    entries = readdirSync(path);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const child = join(path, name);
    try {
      const stat = lstatSync(child);
      if (stat.isSymbolicLink()) continue;
      if (stat.isFile()) total += stat.size;
      else if (stat.isDirectory()) total += directorySize(child);
    } catch {
      continue;
    }
  }
  return total;
}

export function measureVaultStorageFootprint(vaultPath: string): VaultStorageFootprint {
  const sqliteBytes = fileSize(vaultPath);
  const walBytes = fileSize(vaultPath + "-wal");
  const shmBytes = fileSize(vaultPath + "-shm");
  let blobsBytes = directorySize(vaultPath + ".blobs");
  const parent = dirname(vaultPath);
  const prefix = basename(vaultPath) + ".";
  try {
    for (const name of readdirSync(parent)) {
      if (name.startsWith(prefix) && name.endsWith(".audio")) {
        blobsBytes += fileSize(join(parent, name));
      }
    }
  } catch {
    // Missing parent directory reports 0 bytes.
  }
  return {
    sqliteBytes,
    walBytes,
    shmBytes,
    blobsBytes,
    totalBytes: sqliteBytes + walBytes + shmBytes + blobsBytes,
  };
}
