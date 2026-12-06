import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Layer } from "effect";
import {
  createCompatibleTextModel,
  makeModelRegistry,
  ModelRegistry,
  type InjectedModel,
} from "@medsuite/ai-pipeline";
import { ENVIRONMENTS, type Evaluation, type Check } from "./ai-benchmark/environments";

const help = `Pluma Health — model benchmark (synthetic data only)
  bun run benchmark:ai --list
  bun run benchmark:ai --base-url http://127.0.0.1:11234/v1 --model MODEL [--model MODEL2]
Options:
  --profile smoke|full     representative cases or every environment (default full)
  --groups LIST            comma-separated capability groups
  --cases LIST             comma-separated exact environment IDs (overrides profile)
  --repeat N               independent runs per case/model (default 1)
  --format schema|json     endpoint response-format support (default schema)
  --api-key-env NAME       read API key from environment variable; never save it
  --allow-remote-synthetic explicitly permit HTTPS remote endpoints for bundled fictional data only
  --report PATH            JSON report (default output/ai-benchmark/<timestamp>.json)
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
  finishReason: string | null;
  streaming: boolean;
}
interface Row {
  model: string;
  group: string;
  caseId: string;
  repetition: number;
  elapsedMs: number;
  calls: CallMetric[];
  evaluation?: Evaluation;
  error?: string;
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
const mean = (values: number[]) =>
  values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
function summarize(rows: Row[]) {
  const buckets = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.model, row.group]);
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
      const known = calls.flatMap((c) => (c[key] === null ? [] : [c[key]!]));
      return {
        knownTotal: known.reduce((a, b) => a + b, 0),
        reportedCalls: known.length,
        totalCalls: calls.length,
      };
    };
    const sorted = group.map((r) => r.elapsedMs).toSorted((a, b) => a - b);
    return {
      model: group[0]!.model,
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
    };
  });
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

function createCandidate(
  url: URL,
  modelId: string,
  apiKey: string | undefined,
  structured: boolean,
  calls: CallMetric[],
): InjectedModel {
  return createCompatibleTextModel(
    {
      name: "benchmark",
      baseURL: url.href.replace(/\/$/u, ""),
      ...(apiKey && { apiKey }),
      supportsStructuredOutputs: structured,
      fetch: Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const dest = new URL(input instanceof Request ? input.url : input);
          if (dest.origin !== url.origin) throw new Error("Unexpected provider destination");
          const start = performance.now();
          const metric: CallMetric = {
            ms: 0,
            status: null,
            promptTokens: null,
            outputTokens: null,
            reasoningTokens: null,
            finishReason: null,
            streaming: false,
          };
          calls.push(metric);
          try {
            const response = await fetch(input, {
              ...init,
              redirect: "error",
              proxy: false,
              timeout: 120_000,
            });
            metric.status = response.status;
            metric.streaming =
              response.headers.get("content-type")?.includes("text/event-stream") ?? false;
            if (!metric.streaming && response.ok) {
              const json = await response
                .clone()
                .json()
                .catch(() => undefined);
              metric.promptTokens =
                typeof json?.usage?.prompt_tokens === "number" ? json.usage.prompt_tokens : null;
              metric.outputTokens =
                typeof json?.usage?.completion_tokens === "number"
                  ? json.usage.completion_tokens
                  : null;
              metric.reasoningTokens =
                typeof json?.usage?.completion_tokens_details?.reasoning_tokens === "number"
                  ? json.usage.completion_tokens_details.reasoning_tokens
                  : null;
              metric.finishReason =
                typeof json?.choices?.[0]?.finish_reason === "string"
                  ? json.choices[0].finish_reason
                  : null;
            }
            return response;
          } finally {
            metric.ms = Math.round(performance.now() - start);
          }
        },
        { preconnect() {} },
      ),
    },
    modelId,
  );
}

async function main() {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      "base-url": { type: "string", default: "http://127.0.0.1:11234/v1" },
      model: { type: "string", multiple: true },
      profile: { type: "string", default: "full" },
      groups: { type: "string" },
      cases: { type: "string" },
      repeat: { type: "string", default: "1" },
      format: { type: "string", default: "schema" },
      "api-key-env": { type: "string" },
      "allow-remote-synthetic": { type: "boolean" },
      report: { type: "string" },
      list: { type: "boolean" },
      help: { type: "boolean" },
    },
    strict: true,
  });
  if (values.help) {
    console.log(help);
    return;
  }
  if (values.list) {
    for (const e of ENVIRONMENTS) console.log(`${e.id}\t${e.group}\t${e.description}`);
    console.log(`${ENVIRONMENTS.length} environments`);
    return;
  }
  if (!values.model?.length) throw new Error("Specify at least one --model, or use --list.");
  if (!["smoke", "full"].includes(values.profile!)) throw new Error("Invalid profile");
  if (!["schema", "json"].includes(values.format!)) throw new Error("Invalid format");
  const repeat = Number(values.repeat);
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 20)
    throw new Error("Repeat must be 1–20");
  const split = (v: string | undefined) =>
    v
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const groups = split(values.groups),
    ids = split(values.cases);
  for (const id of ids ?? [])
    if (!ENVIRONMENTS.some((e) => e.id === id)) throw new Error(`Unknown case ${id}`);
  for (const group of groups ?? [])
    if (!ENVIRONMENTS.some((e) => e.group === group)) throw new Error(`Unknown group ${group}`);
  const selected = ENVIRONMENTS.filter(
    (e) =>
      (ids ? ids.includes(e.id) : values.profile === "full" || smoke.has(e.id)) &&
      (!groups || groups.includes(e.group)),
  );
  if (!selected.length) throw new Error("No matching cases");
  const url = endpoint(values["base-url"]!, !!values["allow-remote-synthetic"]);
  const key = values["api-key-env"] ? process.env[values["api-key-env"]] : undefined;
  if (values["api-key-env"] && !key) throw new Error("API key environment variable is unset");
  const startedAt = new Date().toISOString();
  const rows: Row[] = [];
  const report = resolve(
    values.report ?? `output/ai-benchmark/${startedAt.replace(/[:.]/gu, "-")}.json`,
  );
  mkdirSync(dirname(report), { recursive: true });
  const git = Bun.spawnSync(["git", "rev-parse", "HEAD"], { stderr: "ignore" })
    .stdout.toString()
    .trim();
  const digest = createHash("sha256");
  for (const file of ["clinical-cases.ts", "fixtures.ts", "environments.ts"]) {
    digest.update(await Bun.file(new URL(`./ai-benchmark/${file}`, import.meta.url)).text());
  }
  const datasetHash = digest.digest("hex");
  const save = () =>
    writeFileSync(
      report,
      JSON.stringify(
        {
          schemaVersion: 1,
          suite: "pluma-ai-capabilities",
          datasetHash,
          gitRevision: git,
          startedAt,
          updatedAt: new Date().toISOString(),
          endpoint: url.origin,
          structuredOutput: values.format,
          models: values.model,
          selectedCases: selected.map((e) => e.id),
          repeat,
          plannedRuns: selected.length * values.model!.length * repeat,
          completedRuns: rows.length,
          summary: summarize(rows),
          rows,
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
  for (const modelId of values.model)
    for (let repetition = 1; repetition <= repeat; repetition++)
      for (const e of selected) {
        const calls: CallMetric[] = [];
        const model = createCandidate(url, modelId, key, values.format === "schema", calls);
        // Synthetic-only dependency injection; the production registry and ZDR settings are not changed.
        const registry = Layer.succeed(
          ModelRegistry,
          makeModelRegistry(
            {},
            {
              models: {
                scribe: model,
                score_router: model,
                score_extractor: model,
                rx_selector: model,
                deidentifier: model,
              },
            },
          ),
        );
        const start = performance.now();
        const row: Row = {
          model: modelId,
          group: e.group,
          caseId: e.id,
          repetition,
          elapsedMs: 0,
          calls,
        };
        try {
          row.evaluation = await e.run({ registry, model });
        } catch (error) {
          row.error = String(error)
            .replaceAll(key ?? "\u0000", "[REDACTED]")
            .slice(0, 1000);
        }
        row.elapsedMs = Math.round(performance.now() - start);
        rows.push(row);
        save();
        const checks = row.evaluation?.checks ?? [];
        console.log(
          `${modelId} ${e.id} ${row.error ? "ERROR" : `${checks.filter((c) => c.pass).length}/${checks.length}`} ${row.elapsedMs}ms ${calls.length} calls`,
        );
      }
  console.table(
    summarize(rows).map(
      ({
        model,
        group,
        cases,
        completed,
        errors,
        contract,
        clinicalSafety,
        heuristic,
        meanMs,
        requests,
      }) => ({
        model,
        group,
        cases,
        completed,
        errors,
        contract: `${contract.passed}/${contract.total}`,
        safety: `${clinicalSafety.passed}/${clinicalSafety.total}`,
        heuristic: `${heuristic.passed}/${heuristic.total}`,
        meanMs,
        requests,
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
