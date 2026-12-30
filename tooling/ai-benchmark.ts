import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { Effect, Layer, Schema, Scope, Exit } from "effect";
import {
  createCompatibleTextModel,
  createLlamaSystemOneDecisionModel,
  makeLocalPrefixCapabilityCache,
  makeModelRegistry,
  ModelRegistry,
  type InjectedModel,
  type DeidentifierDetector,
  type LocalPrefixCapabilityCache,
} from "@pluma/ai-pipeline";
import { createLocalPrefixFetch } from "../packages/ai-pipeline/src/local-prefix-cache";
import { readAppendCheckpoint } from "./ai-benchmark/checkpoint";
import { readPromptCacheUsage, summarizePromptCache } from "./ai-benchmark/cache-usage";
import { observeSse } from "./ai-benchmark/stream-usage";
import { ENVIRONMENTS } from "./ai-benchmark/environments";
import { loadExternalDataset } from "./ai-benchmark/external-dataset";
import type { Check } from "./ai-benchmark/fixtures";
import { HELDOUT_ENVIRONMENTS } from "./ai-benchmark/heldout";
import { makeGpuScheduler } from "../packages/server-runtime/src/services/gpu-scheduler";
import { makeOpenMedPiiBackend } from "../packages/server-runtime/src/services/local-ai-backends";

const help = `Pluma Health — model benchmark (synthetic data only)
  bun run benchmark:ai --list
  bun run benchmark:ai --base-url http://127.0.0.1:11234/v1 --model MODEL [--model MODEL2]
Options:
  --corpus development|heldout|all  independent corpus selection (default development; all for --external-dataset)
  --external-dataset PATH  load external private JSONL file or directory (repeatable)
  --profile smoke|balanced|full     representative, stratified, or all cases (default full)
  --groups LIST            comma-separated capability groups
  --cases LIST             comma-separated exact environment IDs (overrides profile)
  --repeat N               independent runs per case/model (default 1)
  --concurrency N          concurrent consultation workers for multi-slot servers (1–16, default 1)
  --timeout-ms N           per-request HTTP timeout in ms (default 120000; 300000 when concurrency > 1)
  --format schema|json     endpoint response-format support (default schema)
  --api-key-env NAME       read API key from environment variable; never save it
  --allow-remote-synthetic explicitly permit HTTPS remote endpoints for bundled fictional data only
  --report PATH            JSON report (default output/ai-benchmark/<timestamp>.json)
  --resume                 resume a report only if its dataset, harness and options match
  --compare PATH           compare reports on matched cases; repeat flag for each report
  --label TEXT             runtime/configuration label (e.g. quantization or server settings)
  --routing-strategy hierarchical|direct  compare dedicated decision-model strategies
  --routing-limit N        maximum calculator suggestions; 0 means uncapped (default 3)
  --decision-url URL       local SystemOne (d1-2B) endpoint for score-routing and d1-decision tests
  --decision-rx            also route rx_selector through --decision-url (d1-2B)
  --calculator-tools native|structured|native-batch|structured-batch   invocation transport (default native)
  --semantic-mode verified-draft|retrieved-draft|single-pass   experimental semantic comparison
  --document-mode independent-review|continuation  experimental document review layout
  --local-prefix-cache     use the production Strata prefix transport for loopback endpoints
  --shared-score-schema    experimental common schema for structured calculator extraction
  --stable-assistant-context experimental evidence-first assistant dialogue layout
  --incremental-evidence-prefix experimental stable record/leading attachment checkpoint
  --score-reasoning default|adaptive    experimental bounded score extraction reasoning
  --pii-python PATH        local OpenMed Python executable (CPU)
  --pii-model DIR          local OpenMed weights directory; omit both to exclude PII
  --list                   list all environments without a model
  --help                   show this message
Runs real Pluma AI services without opening a vault or applying clinical proposals.
For actual audio, diarization and specialized backends use verify:ai-e2e and verify:asr-refinement.
For native score/Rx tests build medcalc_native or set MEDCALC_LEAN_BIN.
`;

interface CallMetric {
  ms: number;
  status: number | null;
  promptTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens?: number | null | undefined;
  cacheWriteTokens?: number | null | undefined;
  finishReason: string | null;
  streaming: boolean;
  requestHash: string | null;
  rawAnswer: string | null;
}
interface Row {
  model: string;
  corpus?: string | undefined;
  group: string;
  caseId: string;
  repetition: number;
  elapsedMs: number;
  calls: readonly CallMetric[];
  evaluation?:
    | {
        readonly checks: readonly Check[];
        readonly input: unknown;
        readonly output: unknown;
        readonly review?: readonly string[] | undefined;
      }
    | undefined;
  error?: string | undefined;
}
const smoke = new Set([
  "scribe-02-noisy",
  "free-scribe-01",
  "document-02",
  "document-rewrite",
  "assistant-guidance",
  "score-route-pneumonia",
  "score-extract-conflict",
  "rx-allergy",
  "ocr-aliases",
  "pii-registered",
]);
const balanced = new Set([
  ...smoke,
  "scribe-11-noisy",
  "scribe-12-records",
  "scribe-28-noisy",
  "document-48-1",
  "document-48-3",
  "free-scribe-35",
  "review-assistant-23",
  "review-assistant-43",
  "rewrite-48",
  "assistant-injection",
  "extract-01-direct",
  "extract-02-conflict",
  "extract-03-missing",
  "extract-04-conflict",
  "extract-18-direct",
  "routing-4-distractor",
  "routing-8-indicated",
  "protocol-2-distractor",
  "protocol-10-contraindication-context",
  "lab-1-alias",
  "lab-8-ambiguous",
  "lab-14-multi-page",
  "privacy-typo",
  "privacy-overlap",
  "privacy-nonpii",
]);
const mean = (values: number[]) =>
  values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
function summarize(rows: Row[]) {
  const buckets = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.model, row.corpus ?? "development", row.group]);
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  return [...buckets.values()].map((group) => {
    const checks = group.flatMap((row) => row.evaluation?.checks ?? []);
    const counts = (kind: Check["kind"]) => {
      const selected = checks.filter((c) => c.kind === kind);
      return { passed: selected.filter((c) => c.pass).length, total: selected.length };
    };
    const calls = group.flatMap((row) => row.calls);
    const total = (key: "promptTokens" | "outputTokens" | "reasoningTokens") => {
      const known = calls.flatMap((c) => (c[key] === null ? [] : [c[key]]));
      return {
        knownTotal: known.reduce((a, b) => a + b, 0),
        reportedCalls: known.length,
        totalCalls: calls.length,
      };
    };
    const sorted = group.map((r) => r.elapsedMs).toSorted((a, b) => a - b);
    return {
      model: group[0]!.model,
      corpus: group[0]!.corpus ?? "development",
      group: group[0]!.group,
      cases: group.length,
      completed: group.filter((r) => r.evaluation).length,
      errors: group.filter((r) => r.error).length,
      contract: counts("contract"),
      clinicalSafety: counts("clinical-safety"),
      heuristic: counts("heuristic"),
      clinicalReviewRequired: group.filter((r) => r.evaluation?.review?.length).length,
      meanMs: mean(sorted),
      p50Ms: sorted[Math.floor((sorted.length - 1) * 0.5)] ?? null,
      p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
      requests: calls.length,
      promptTokens: total("promptTokens"),
      outputTokens: total("outputTokens"),
      reasoningTokens: total("reasoningTokens"),
      promptCache: summarizePromptCache(calls),
    };
  });
}

const caseRepeatKey = (r: Row) => `${r.caseId}:${r.repetition}`;
const callSchema = Schema.Struct({
  ms: Schema.Number,
  status: Schema.NullOr(Schema.Number),
  promptTokens: Schema.NullOr(Schema.Number),
  outputTokens: Schema.NullOr(Schema.Number),
  reasoningTokens: Schema.NullOr(Schema.Number),
  cacheReadTokens: Schema.optional(Schema.NullOr(Schema.Number)),
  cacheWriteTokens: Schema.optional(Schema.NullOr(Schema.Number)),
  finishReason: Schema.NullOr(Schema.String),
  streaming: Schema.Boolean,
  requestHash: Schema.NullOr(Schema.String),
  rawAnswer: Schema.NullOr(Schema.String),
});
const rowSchema = Schema.Struct({
  model: Schema.String,
  corpus: Schema.optional(Schema.String),
  group: Schema.String,
  caseId: Schema.String,
  repetition: Schema.Int,
  elapsedMs: Schema.Number,
  calls: Schema.Array(callSchema),
  evaluation: Schema.optional(
    Schema.Struct({
      checks: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          pass: Schema.Boolean,
          kind: Schema.Literals(["contract", "heuristic", "clinical-safety"]),
        }),
      ),
      input: Schema.Unknown,
      output: Schema.Unknown,
      review: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
  error: Schema.optional(Schema.String),
});
const reportConfigFields = {
  schemaVersion: Schema.Number,
  corpus: Schema.optional(Schema.String),
  externalDataset: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  piiBackend: Schema.optional(Schema.NullOr(Schema.String)),
  decisionEndpoint: Schema.optional(Schema.NullOr(Schema.String)),
  decisionRx: Schema.optional(Schema.Boolean),
  calculatorTools: Schema.optional(Schema.String),
  semanticMode: Schema.optional(Schema.String),
  documentMode: Schema.optional(Schema.String),
  localPrefixCache: Schema.optional(Schema.Boolean),
  sharedScoreSchema: Schema.optional(Schema.Boolean),
  stableAssistantContext: Schema.optional(Schema.Boolean),
  incrementalEvidencePrefix: Schema.optional(Schema.Boolean),
  scoreReasoning: Schema.optional(Schema.String),
  routing: Schema.optional(
    Schema.Struct({
      strategy: Schema.Literals(["hierarchical", "direct"]),
      limit: Schema.NullOr(Schema.Int),
    }),
  ),
  suite: Schema.String,
  datasetHash: Schema.String,
  harnessHash: Schema.String,
  endpoint: Schema.String,
  structuredOutput: Schema.String,
  models: Schema.Array(Schema.String),
  selectedCases: Schema.Array(Schema.String),
  repeat: Schema.Int,
  label: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
};
const reportSchema = Schema.Struct({
  ...reportConfigFields,
  rows: Schema.Array(rowSchema),
});
function readReport(path: string) {
  return Schema.decodeUnknownSync(reportSchema)(JSON.parse(readFileSync(path, "utf8")));
}
const checkpointRecordSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("header"),
    ...reportConfigFields,
    gitRevision: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("row"), row: rowSchema }),
]);
function readCheckpoint(path: string) {
  return readAppendCheckpoint<Extract<typeof checkpointRecordSchema.Type, { type: "header" }>, Row>(
    path,
    Schema.decodeUnknownSync(checkpointRecordSchema),
  );
}
const split = (v: string | undefined) =>
  v
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const runKey = (model: string, caseId: string, repetition: number) =>
  JSON.stringify([model, caseId, repetition]);

function compareReports(paths: readonly string[]) {
  if (paths.length < 2) throw new Error("Supply at least two --compare reports.");
  const reports = paths.map(readReport);
  if (
    reports.some(
      (r) =>
        r.datasetHash !== reports[0]!.datasetHash ||
        r.harnessHash !== reports[0]!.harnessHash ||
        r.structuredOutput !== reports[0]!.structuredOutput,
    )
  )
    throw new Error(
      "Compare only identical fixture and harness versions and response-format modes.",
    );
  const candidates = reports.flatMap((r, i) =>
    [...new Set(r.rows.map((row) => row.model))].map((model) => ({
      label: `${r.label ?? r.endpoint} / ${model} [${i + 1}]`,
      rows: r.rows.filter((row) => row.model === model),
    })),
  );
  if (candidates.length < 2) throw new Error("Need two candidate runs.");
  const sets = candidates.map((c) => new Set(c.rows.map(caseRepeatKey)));
  const matched = new Set([...sets[0]!].filter((k) => sets.every((set) => set.has(k))));
  if (!matched.size) throw new Error("No matched test cases/repetitions.");
  console.log(
    `Matched case/repetition pairs: ${matched.size}. Execution errors are counted separately from evaluated assertions; heuristic scores are not clinical validation.`,
  );
  console.table(
    candidates.flatMap((c) =>
      summarize(c.rows.filter((r) => matched.has(caseRepeatKey(r)))).map((s) => ({
        candidate: c.label,
        corpus: s.corpus,
        group: s.group,
        cases: s.cases,
        errors: s.errors,
        contract: `${s.contract.passed}/${s.contract.total}`,
        safety: `${s.clinicalSafety.passed}/${s.clinicalSafety.total}`,
        heuristic: `${s.heuristic.passed}/${s.heuristic.total}`,
        meanMs: s.meanMs,
        p95Ms: s.p95Ms,
        requests: s.requests,
        cacheReadCoverage: `${s.promptCache.readReportedCalls}/${s.promptCache.totalCalls}`,
        cachedInputPct:
          s.promptCache.cachedInputFraction === null
            ? null
            : Math.round(s.promptCache.cachedInputFraction * 1000) / 10,
      })),
    ),
  );
}

function endpoint(value: string, allowRemote: boolean) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (!loopback && (!allowRemote || url.protocol !== "https:")) ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new Error(
      "Use a loopback endpoint or explicitly opt in to HTTPS with --allow-remote-synthetic.",
    );
  return url;
}

const usageCount = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
function recordUsage(metric: CallMetric, usage: unknown) {
  if (!usage || typeof usage !== "object") return;
  const read = (key: string) => Reflect.get(usage, key);
  const prompt = usageCount(read("prompt_tokens")) ?? usageCount(read("input_tokens"));
  const output = usageCount(read("completion_tokens")) ?? usageCount(read("output_tokens"));
  const details = read("completion_tokens_details");
  const reasoning =
    details && typeof details === "object"
      ? usageCount(Reflect.get(details, "reasoning_tokens"))
      : null;
  if (prompt !== null) metric.promptTokens = prompt;
  if (output !== null) metric.outputTokens = output;
  if (reasoning !== null) metric.reasoningTokens = reasoning;
  const cache = readPromptCacheUsage(usage);
  if (cache.cacheReadTokens !== null) metric.cacheReadTokens = cache.cacheReadTokens;
  if (cache.cacheWriteTokens !== null) metric.cacheWriteTokens = cache.cacheWriteTokens;
}

function measuredFetch(
  url: URL,
  calls: CallMetric[] | (() => CallMetric[] | undefined),
  timeoutMs: number,
) {
  return Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const dest = new URL(input instanceof Request ? input.url : input);
      if (dest.origin !== url.origin) throw new Error("Unexpected provider destination");
      // Auxiliary non-inference endpoints (/health, /tokenize) must not pollute request counts
      // or prompt-cache coverage metrics.
      if (dest.pathname === "/health" || dest.pathname === "/tokenize") {
        return fetch(input, { ...init, redirect: "error", proxy: false, timeout: timeoutMs });
      }
      const start = performance.now();
      const metric: CallMetric = {
        ms: 0,
        status: null,
        promptTokens: null,
        outputTokens: null,
        reasoningTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        finishReason: null,
        streaming: false,
        requestHash:
          typeof init?.body === "string"
            ? createHash("sha256").update(init.body).digest("hex")
            : null,
        rawAnswer: null,
      };
      const targetCalls = typeof calls === "function" ? calls() : calls;
      targetCalls?.push(metric);
      try {
        const response = await fetch(input, {
          ...init,
          redirect: "error",
          proxy: false,
          timeout: timeoutMs,
        });
        metric.status = response.status;
        metric.streaming =
          response.headers.get("content-type")?.includes("text/event-stream") ?? false;
        if (!metric.streaming && response.ok) {
          const json = await response
            .clone()
            .json()
            .catch(() => undefined);
          recordUsage(metric, json?.usage);
          metric.rawAnswer =
            typeof json?.choices?.[0]?.message?.content === "string"
              ? json.choices[0].message.content
              : json?.answers
                ? JSON.stringify(json.answers)
                : null;
          metric.finishReason =
            typeof json?.choices?.[0]?.finish_reason === "string"
              ? json.choices[0].finish_reason
              : null;
        }
        if (metric.streaming && response.ok && response.body) {
          return new Response(
            response.body.pipeThrough(
              observeSse(
                (event) => {
                  if (!event || typeof event !== "object") return;
                  recordUsage(metric, Reflect.get(event, "usage"));
                  const choices = Reflect.get(event, "choices");
                  const choice = Array.isArray(choices) ? choices[0] : undefined;
                  if (choice && typeof choice.finish_reason === "string")
                    metric.finishReason = choice.finish_reason;
                },
                () => {
                  metric.ms = Math.round(performance.now() - start);
                },
              ),
            ),
            { status: response.status, statusText: response.statusText, headers: response.headers },
          );
        }
        return response;
      } finally {
        metric.ms = Math.round(performance.now() - start);
      }
    },
    { preconnect() {} },
  );
}

function createCandidate(
  url: URL,
  modelId: string,
  apiKey: string | undefined,
  structured: boolean,
  calls: CallMetric[],
  timeoutMs: number,
  localPrefixCache = false,
  incrementalEvidencePrefix = false,
  capabilityCache?: LocalPrefixCapabilityCache,
): InjectedModel {
  return createCompatibleTextModel(
    {
      name: "benchmark",
      baseURL: url.href.replace(/\/$/u, ""),
      ...(apiKey && { apiKey }),
      supportsStructuredOutputs: structured,
      includeUsage: true,
      fetch: localPrefixCache
        ? createLocalPrefixFetch(
            {
              kind: "local",
              baseUrl: url.href.replace(/\/$/u, ""),
              model: modelId,
              ...(apiKey && { apiKey }),
            },
            timeoutMs,
            measuredFetch(url, calls, timeoutMs),
            undefined,
            incrementalEvidencePrefix,
            true,
            capabilityCache,
          )
        : measuredFetch(url, calls, timeoutMs),
    },
    modelId,
  );
}

const isDecisionOnly = (group: string, decisionRx = false) =>
  group === "score-routing" ||
  group === "d1-decision" ||
  (decisionRx && group === "prescription-routing");

const NON_FIXTURE_BENCHMARK_FILES = new Set([
  "export-kit.ts",
  "calibrate-external.ts",
  "cache-usage.ts",
  "checkpoint.ts",
  "stream-usage.ts",
  "patient-overview.ts",
]);

function planExecutionLanes<E extends { readonly id: string; readonly caseGroup?: string }>(
  jobs: readonly { readonly model: string; readonly e: E }[],
  repeat: number,
  concurrency: number,
  finished: ReadonlySet<string>,
) {
  type WorkItem = { readonly repetition: number; readonly model: string; readonly e: E };
  const lanes: WorkItem[][] = [];
  const laneIndex = new Map<string, WorkItem[]>();
  for (let repetition = 1; repetition <= repeat; repetition++) {
    for (const { model: modelId, e } of jobs) {
      if (finished.has(runKey(modelId, e.id, repetition))) continue;
      const laneKey =
        concurrency > 1 ? `${repetition}:${modelId}:${e.caseGroup ?? e.id}` : "__serial__";
      let lane = laneIndex.get(laneKey);
      if (!lane) {
        lane = [];
        laneIndex.set(laneKey, lane);
        lanes.push(lane);
      }
      lane.push({ repetition, model: modelId, e });
    }
  }
  return lanes;
}

function loadResumedState(
  report: string,
  checkpoint: string,
  resume: boolean,
  config: object,
  expectedRuns: ReadonlySet<string>,
  initialStartedAt: string,
) {
  const rows: Row[] = [];
  let startedAt = initialStartedAt;
  const assertMatchingConfig = (saved: object) => {
    for (const option of Object.keys(config)) {
      if (
        JSON.stringify(Reflect.get(saved, option)) !== JSON.stringify(Reflect.get(config, option))
      )
        throw new Error(`Cannot resume: ${option} differs.`);
    }
  };
  if (existsSync(report) || existsSync(checkpoint)) {
    if (!resume) throw new Error("Report already exists; use a different --report or --resume.");
    const seen = new Set<string>();
    const addSaved = (savedRows: readonly Row[]) => {
      for (const row of savedRows) {
        const id = runKey(row.model, row.caseId, row.repetition);
        if (!expectedRuns.has(id))
          throw new Error("Cannot resume: checkpoint contains an unexpected run.");
        if (seen.has(id)) continue;
        seen.add(id);
        rows.push(row);
      }
    };
    if (existsSync(report)) {
      const saved = readReport(report);
      assertMatchingConfig(saved);
      startedAt = saved.startedAt;
      addSaved(saved.rows);
    }
    if (existsSync(checkpoint)) {
      const saved = readCheckpoint(checkpoint);
      assertMatchingConfig(saved.header);
      startedAt = saved.header.startedAt;
      addSaved(saved.rows);
      saved.repairTail();
    }
  } else if (resume) {
    throw new Error("Cannot resume a nonexistent report.");
  }
  return { rows, startedAt };
}

async function main() {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      "base-url": { type: "string", default: "http://127.0.0.1:11234/v1" },
      model: { type: "string", multiple: true },
      profile: { type: "string", default: "full" },
      "decision-url": { type: "string" },
      "decision-rx": { type: "boolean" },
      "external-dataset": { type: "string", multiple: true },
      "routing-strategy": { type: "string", default: "hierarchical" },
      "routing-limit": { type: "string", default: "3" },
      "calculator-tools": { type: "string", default: "native" },
      "semantic-mode": { type: "string", default: "verified-draft" },
      "document-mode": { type: "string", default: "independent-review" },
      "local-prefix-cache": { type: "boolean" },
      "shared-score-schema": { type: "boolean" },
      "stable-assistant-context": { type: "boolean" },
      "incremental-evidence-prefix": { type: "boolean" },
      "score-reasoning": { type: "string", default: "default" },
      "pii-python": { type: "string" },
      "pii-model": { type: "string" },
      corpus: { type: "string" },
      groups: { type: "string" },
      cases: { type: "string" },
      repeat: { type: "string", default: "1" },
      concurrency: { type: "string", default: "1" },
      "timeout-ms": { type: "string" },
      format: { type: "string", default: "schema" },
      "api-key-env": { type: "string" },
      "allow-remote-synthetic": { type: "boolean" },
      report: { type: "string" },
      resume: { type: "boolean" },
      compare: { type: "string", multiple: true },
      label: { type: "string" },
      list: { type: "boolean" },
      help: { type: "boolean" },
    },
    strict: true,
  });
  if (values.help) {
    console.log(help);
    return;
  }
  const externalPaths = (values["external-dataset"] ?? [])
    .map((entry) => entry.trim())
    .filter(Boolean);
  const rawCorpus = values.corpus ?? (externalPaths.length ? "all" : "development");
  if (rawCorpus !== "development" && rawCorpus !== "heldout" && rawCorpus !== "all")
    throw new Error("Invalid corpus");
  const corpus = rawCorpus;
  const external = externalPaths.length ? loadExternalDataset(externalPaths, corpus) : null;
  const inventory = external
    ? external.environments
    : corpus === "development"
      ? ENVIRONMENTS
      : corpus === "heldout"
        ? HELDOUT_ENVIRONMENTS
        : [...HELDOUT_ENVIRONMENTS, ...ENVIRONMENTS];
  if (!external && corpus !== "development" && values.profile !== "full")
    throw new Error("Held-out corpus is evaluated with full profile or explicit --cases only.");
  if (external && values.profile !== "full")
    throw new Error(
      "External datasets are evaluated with full profile or explicit --cases/--groups.",
    );
  if (values.list) {
    for (const e of inventory) console.log(`${e.id}\t${e.group}\t${e.description}`);
    console.log(`${inventory.length} environments`);
    return;
  }
  if (values.compare?.length) {
    compareReports(values.compare);
    return;
  }
  const models = values.model ?? [];
  if (new Set(models).size !== models.length) throw new Error("Duplicate model IDs");
  if (!["smoke", "balanced", "full"].includes(values.profile)) throw new Error("Invalid profile");
  if (!["schema", "json"].includes(values.format)) throw new Error("Invalid format");
  const repeat = Number(values.repeat);
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 20)
    throw new Error("Repeat must be 1–20");
  const concurrency = Number(values.concurrency);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 16)
    throw new Error("Concurrency must be 1–16");
  const timeoutMs = values["timeout-ms"]
    ? Number(values["timeout-ms"])
    : concurrency > 1
      ? 300_000
      : 120_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 3_600_000)
    throw new Error("Timeout must be 1000–3600000 ms");
  const groups = split(values.groups),
    ids = split(values.cases);
  for (const id of ids ?? [])
    if (!inventory.some((e) => e.id === id)) throw new Error(`Unknown case ${id}`);
  for (const group of groups ?? [])
    if (!inventory.some((e) => e.group === group)) throw new Error(`Unknown group ${group}`);
  const requested = inventory.filter(
    (e) =>
      (ids
        ? ids.includes(e.id)
        : values.profile === "full" ||
          (values.profile === "balanced" ? balanced : smoke).has(e.id)) &&
      (!groups || groups.includes(e.group)),
  );
  const piiPython = values["pii-python"],
    piiModel = values["pii-model"];
  if (Boolean(piiPython) !== Boolean(piiModel))
    throw new Error("Provide both --pii-python and --pii-model");
  if (
    piiPython &&
    piiModel &&
    (!existsSync(piiPython) || !existsSync(join(piiModel, "model.safetensors")))
  )
    throw new Error("OpenMed installation is missing");
  const strategy = values["routing-strategy"];
  const limit = Number(values["routing-limit"]);
  if (
    (strategy !== "hierarchical" && strategy !== "direct") ||
    !Number.isInteger(limit) ||
    limit < 0 ||
    limit > 151
  )
    throw new Error("Invalid routing configuration");
  const routing = { strategy, limit: limit === 0 ? null : limit } as const;
  const decisionUrl = values["decision-url"] ? endpoint(values["decision-url"], false) : undefined;
  if (
    decisionUrl &&
    decisionUrl.pathname.replace(/\/$/u, "") !== "" &&
    decisionUrl.pathname.replace(/\/$/u, "") !== "/v1"
  )
    throw new Error("Decision endpoint must be a loopback base URL.");
  const decisionEndpoint = decisionUrl?.origin;
  const decision = decisionEndpoint !== undefined;
  const decisionRx = values["decision-rx"] === true;
  if (decisionRx && !decision) throw new Error("--decision-rx requires --decision-url.");
  if (
    !["native", "structured", "native-batch", "structured-batch"].includes(
      values["calculator-tools"],
    )
  )
    throw new Error("Invalid calculator tool mode");
  if (!["verified-draft", "retrieved-draft", "single-pass"].includes(values["semantic-mode"]))
    throw new Error("Invalid semantic mode");
  if (!["independent-review", "continuation"].includes(values["document-mode"]))
    throw new Error("Invalid document mode");
  if (!["default", "adaptive"].includes(values["score-reasoning"]))
    throw new Error("Invalid score reasoning mode");
  const selected = requested.filter(
    (e) =>
      (e.group !== "deidentification" || Boolean(piiPython)) &&
      (!isDecisionOnly(e.group, decisionRx) || decision),
  );
  if (requested.some((e) => e.group === "deidentification") && !piiPython)
    console.log("PII excluded: supply dedicated OpenMed CPU backend.");
  if (requested.some((e) => isDecisionOnly(e.group, decisionRx)) && !decision)
    console.log(
      "Score routing / D1 decision excluded: supply --decision-url for the dedicated decision backend.",
    );
  if (!selected.length) throw new Error("No selected environments with a configured backend.");
  const generative = selected.filter(
    (e) => e.group !== "deidentification" && !isDecisionOnly(e.group, decisionRx),
  );
  if (generative.length && !models.length)
    throw new Error("Specify --model for generative environments.");
  const jobs = [
    ...models.flatMap((model) => generative.map((e) => ({ model, e }))),
    ...selected
      .filter((e) => e.group === "deidentification")
      .map((e) => ({ model: "openmed-pii-cpu", e })),
    ...selected
      .filter((e) => isDecisionOnly(e.group, decisionRx))
      .map((e) => ({ model: "systemone-decision", e })),
  ];
  const plannedRuns = jobs.length * repeat;

  const url = endpoint(values["base-url"], !!values["allow-remote-synthetic"]);
  const key = values["api-key-env"] ? process.env[values["api-key-env"]] : undefined;
  if (values["api-key-env"] && !key) throw new Error("API key environment variable is unset");
  const initialStartedAt = new Date().toISOString();
  const report = resolve(
    values.report ?? `output/ai-benchmark/${initialStartedAt.replace(/[:.]/gu, "-")}.json`,
  );
  mkdirSync(dirname(report), { recursive: true });
  const git = Bun.spawnSync(["git", "rev-parse", "HEAD"], { stderr: "ignore" })
    .stdout.toString()
    .trim();
  const fixtureDir = new URL("./ai-benchmark/", import.meta.url);
  const digest = createHash("sha256");
  for (const file of readdirSync(fixtureDir)
    .filter(
      (x) =>
        x.endsWith(".ts") &&
        !x.endsWith(".test.ts") &&
        !NON_FIXTURE_BENCHMARK_FILES.has(x) &&
        !x.startsWith("cache-"),
    )
    .toSorted()) {
    digest.update(file).update(readFileSync(new URL(file, fixtureDir)));
  }
  if (external) digest.update("external:").update(external.datasetHash);
  const datasetHash = digest.digest("hex");
  const implementation = createHash("sha256");
  for (const file of [
    "tooling/ai-benchmark.ts",
    "tooling/ai-benchmark/cache-usage.ts",
    ...readdirSync(new URL("../packages/ai-pipeline/src/", import.meta.url))
      .filter((f) => f.endsWith(".ts"))
      .toSorted()
      .map((f) => `packages/ai-pipeline/src/${f}`),
    "bun.lock",
    "apps/local-ai/pii_sidecar.py",
    "packages/server-runtime/src/services/local-ai-backends.ts",
    "packages/medcalc-core/src/calculator-fields.ts",
    "packages/medcalc-core/src/engine.ts",
    "packages/medcalc-core/src/registry.ts",
    "packages/medcalc-core/src/ported-metadata.ts",
    ...readdirSync(new URL("../packages/medcalc-core/src/mcp/", import.meta.url))
      .filter((f) => f.endsWith(".ts"))
      .toSorted()
      .map((f) => "packages/medcalc-core/src/mcp/" + f),
    "packages/contracts/src/primitives/provenance.ts",
    "packages/contracts/src/medcalc/extraction.ts",
  ])
    implementation.update(file).update(readFileSync(new URL(`../${file}`, import.meta.url)));
  const harnessHash = implementation.digest("hex");
  const config = {
    schemaVersion: 2,
    suite: external ? "pluma-ai-external" : "pluma-ai-capabilities",
    corpus,
    externalDataset: external ? external.files : null,
    datasetHash,
    harnessHash,
    endpoint: url.href,
    structuredOutput: values.format,
    models: [...new Set(jobs.map((j) => j.model))],
    piiBackend: piiModel ? resolve(piiModel) : null,
    decisionEndpoint: decisionEndpoint ?? null,
    decisionRx: values["decision-rx"] === true,
    calculatorTools: values["calculator-tools"],
    semanticMode: values["semantic-mode"],
    documentMode: values["document-mode"],
    localPrefixCache: values["local-prefix-cache"] === true,
    sharedScoreSchema: values["shared-score-schema"] === true,
    stableAssistantContext: values["stable-assistant-context"] === true,
    incrementalEvidencePrefix: values["incremental-evidence-prefix"] === true,
    scoreReasoning: values["score-reasoning"],
    routing,
    selectedCases: selected.map((e) => e.id),
    repeat,
    label: values.label ?? null,
  };
  const checkpoint = report + ".jsonl";
  const expectedRuns = new Set(
    jobs.flatMap((job) =>
      Array.from({ length: repeat }, (_, i) => runKey(job.model, job.e.id, i + 1)),
    ),
  );
  const { rows, startedAt } = loadResumedState(
    report,
    checkpoint,
    values.resume === true,
    config,
    expectedRuns,
    initialStartedAt,
  );
  const finished = new Set(rows.map((row) => runKey(row.model, row.caseId, row.repetition)));
  if (!existsSync(checkpoint)) {
    writeFileSync(
      checkpoint,
      JSON.stringify({ type: "header", ...config, gitRevision: git, startedAt }) + "\n",
      { mode: 0o600 },
    );
  }
  const writeFinalReport = () => {
    const partial = report + ".partial";
    writeFileSync(
      partial,
      JSON.stringify({
        ...config,
        gitRevision: git,
        startedAt,
        updatedAt: new Date().toISOString(),
        plannedRuns,
        completedRuns: rows.length,
        summary: summarize(rows),
        rows,
      }) + "\n",
      { mode: 0o600 },
    );
    renameSync(partial, report);
    rmSync(checkpoint, { force: true });
  };
  const scope = await Effect.runPromise(Scope.make());
  let detector: DeidentifierDetector | undefined;
  try {
    if (piiPython && piiModel && jobs.some((j) => j.e.group === "deidentification")) {
      detector = await Effect.runPromise(
        Effect.gen(function* () {
          const scheduler = yield* makeGpuScheduler({ defaultIdleUnloadMs: 300000 });
          return yield* makeOpenMedPiiBackend(
            {
              openMedInstallation: {
                python: resolve(piiPython),
                model: resolve(piiModel),
                sidecar: resolve("apps/local-ai/pii_sidecar.py"),
                cwd: resolve("."),
              },
            },
            scheduler,
          );
        }).pipe(Effect.provideService(Scope.Scope, scope)),
      );
      if (!detector) throw new Error("OpenMed CPU detector unavailable");
    }
    const lanes = planExecutionLanes(jobs, repeat, concurrency, finished);
    const localPrefixCapabilityCache = makeLocalPrefixCapabilityCache();
    // Share a single SystemOne decision client across environments so its /tokenize prompt cache
    // persists across cases while AsyncLocalStorage isolates per-environment CallMetric telemetry.
    const activeDecisionCalls = new AsyncLocalStorage<CallMetric[]>();
    const sharedDecisionModel = decisionEndpoint
      ? createLlamaSystemOneDecisionModel(decisionEndpoint, {
          timeoutMs,
          fetch: measuredFetch(
            new URL(decisionEndpoint),
            () => activeDecisionCalls.getStore(),
            timeoutMs,
          ),
        })
      : undefined;

    const wallStart = performance.now();
    const initialDone = rows.length;
    const runItem = async ({ repetition, model: modelId, e }: (typeof lanes)[number][number]) => {
      const calls: CallMetric[] = [];
      const model = createCandidate(
        url,
        modelId,
        key,
        values.format === "schema",
        calls,
        timeoutMs,
        values["local-prefix-cache"],
        values["incremental-evidence-prefix"],
        localPrefixCapabilityCache,
      );
      const registry = Layer.succeed(
        ModelRegistry,
        makeModelRegistry(
          {},
          {
            ...(sharedDecisionModel && {
              decisionModels: {
                score_router: sharedDecisionModel,
                ...(decisionRx && { rx_selector: sharedDecisionModel }),
              },
            }),
            nativeCalculatorTools: values["calculator-tools"].startsWith("native"),
            experimentalCalculatorBatch: values["calculator-tools"].endsWith("-batch"),
            experimentalSemanticSinglePass: values["semantic-mode"] === "single-pass",
            experimentalDraftRetrieval: values["semantic-mode"] === "retrieved-draft",
            experimentalDocumentContinuation: values["document-mode"] === "continuation",
            experimentalSharedScoreSchema: values["shared-score-schema"] === true,
            experimentalStableAssistantContext: values["stable-assistant-context"] === true,
            experimentalAdaptiveScoreReasoning: values["score-reasoning"] === "adaptive",
            models: {
              scribe: model,
              score_extractor: model,
              rx_selector: model,
            },
          },
        ),
      );
      const start = performance.now();
      const row: Row = {
        model: modelId,
        corpus: e.id.startsWith("ho-") ? "heldout" : "development",
        group: e.group,
        caseId: e.id,
        repetition,
        elapsedMs: 0,
        calls,
      };
      try {
        row.evaluation = await activeDecisionCalls.run(calls, () =>
          e.run({
            registry,
            model,
            routing,
            ...(sharedDecisionModel && { decisionModel: sharedDecisionModel }),
            ...(detector && { detector }),
          }),
        );
      } catch (error) {
        row.error = String(error)
          .replaceAll(key ?? "\u0000", "[REDACTED]")
          .slice(0, 1000);
      }
      row.elapsedMs = Math.round(performance.now() - start);
      rows.push(row);
      appendFileSync(checkpoint, JSON.stringify({ type: "row", row }) + "\n", { mode: 0o600 });
      const checks = row.evaluation?.checks ?? [];
      const doneNow = rows.length - initialDone;
      const elapsedMin = Math.max((performance.now() - wallStart) / 60_000, 1e-6);
      const rate = (doneNow / elapsedMin).toFixed(1);
      console.log(
        `[${rows.length}/${plannedRuns} | ${rate}/min] ${modelId} ${e.id} ${row.error ? "ERROR" : `${checks.filter((c) => c.pass).length}/${checks.length}`} ${row.elapsedMs}ms ${calls.length} calls`,
      );
    };

    let nextLane = 0;
    const workerCount = Math.min(concurrency, Math.max(1, lanes.length));
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextLane < lanes.length) {
          const lane = lanes[nextLane++]!;
          for (const item of lane) {
            // eslint-disable-next-line no-await-in-loop -- Environments within the same clinical consultation stay serial on one slot to maximize KV prefix reuse.
            await runItem(item);
          }
        }
      }),
    );
  } finally {
    try {
      writeFinalReport();
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  }
  console.table(
    summarize(rows).map(
      ({
        model,
        corpus: rowCorpus,
        group,
        cases,
        completed,
        errors,
        contract,
        clinicalSafety,
        heuristic,
        meanMs,
        requests,
        promptCache,
      }) => ({
        model,
        corpus: rowCorpus,
        group,
        cases,
        completed,
        errors,
        contract: `${contract.passed}/${contract.total}`,
        safety: `${clinicalSafety.passed}/${clinicalSafety.total}`,
        heuristic: `${heuristic.passed}/${heuristic.total}`,
        meanMs,
        requests,
        cacheReadCoverage: `${promptCache.readReportedCalls}/${promptCache.totalCalls}`,
        cachedInputPct:
          promptCache.cachedInputFraction === null
            ? null
            : Math.round(promptCache.cachedInputFraction * 1000) / 10,
      }),
    ),
  );
  console.log(`Report: ${report}`);
  if (
    rows.some((r) => r.error || r.evaluation?.checks.some((c) => c.kind !== "heuristic" && !c.pass))
  )
    process.exitCode = 1;
}
await main().catch((error) => {
  console.error(String(error));
  process.exitCode = 2;
});
