// Reproducible mixed-role transport diagnostic. All inputs are synthetic.
// Cache telemetry comes only from the backend; cancelled requests are unknown.
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createLocalPrefixFetch } from "../../packages/ai-pipeline/src/local-prefix-cache";
import { makePrefixAdmission } from "../../packages/ai-pipeline/src/prefix-admission";
import { readPromptCacheUsage, summarizePromptCache } from "./cache-usage";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    "base-url": { type: "string", default: "http://127.0.0.1:11234/v1" },
    model: { type: "string", default: "inkling-2-mini-sq-10" },
    mode: { type: "string", default: "snapshot" },
    seed: { type: "string", default: "42" },
    namespace: { type: "string", default: "A" },
    report: { type: "string", default: "output/cache-evolving.json" },
  },
});
const url = new URL(values["base-url"]);
if (
  url.protocol !== "http:" ||
  url.hostname !== "127.0.0.1" ||
  url.pathname !== "/v1" ||
  url.username ||
  url.password ||
  url.search ||
  url.hash
)
  throw new Error("Only isolated IPv4 loopback endpoints are allowed.");
if (!["snapshot", "incremental", "adaptive"].includes(values.mode)) throw new Error("Invalid mode");
if (!/^[A-Z]$/u.test(values.namespace)) throw new Error("Use one synthetic namespace letter");
let seed = Number(values.seed);
if (!Number.isSafeInteger(seed)) throw new Error("Invalid seed");
function random() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 4294967296;
}
type Kind = "document" | "assistant" | "score" | "side";
type Job = { scope: string; kind: Kind; revision: number; id: number; cancel?: boolean };
const jobs: Job[] = [];
const phases: readonly (readonly [string, Kind, number][])[] = [
  [
    ["A", "document", 0],
    ["B", "assistant", 0],
    ["A", "document", 0],
  ],
  [
    ["A", "document", 1],
    ["B", "assistant", 0],
    ["A", "score", 0],
  ],
  [
    ["A", "document", 2],
    ["B", "assistant", 1],
    ["C", "score", 0],
  ],
  [
    ["A", "document", 2],
    ["B", "assistant", 1],
    ["A", "document", 2],
  ],
  [
    ["A", "score", 1],
    ["A", "document", 3],
    ["B", "assistant", 2],
  ],
  [
    ["A", "document", 3],
    ["B", "assistant", 2],
    ["C", "side", 0],
  ],
];
const admission = makePrefixAdmission({ concurrency: 3, maxPending: 16, maxWaitMs: 90_000 });
const scopeIds = ["A", "B", "C"];
const transports = new Map(
  scopeIds.map((scope) => [
    scope,
    createLocalPrefixFetch(
      { kind: "local", baseUrl: url.href, model: values.model },
      180_000,
      fetch,
      { admission, scope: values.namespace + scope },
      values.mode === "adaptive" ? "adaptive" : values.mode === "incremental",
    ),
  ]),
);
function evidence(scope: string, revision: number) {
  // First chart block changes only at revision 3; later attachments may change
  // independently. Revision identity is explicit in the requested output.
  const marker = revision === 3 ? "REVISADO" : "ORIGINAL";
  return Array.from(
    { length: 52 },
    (_, i) =>
      `Registro fictício ${values.namespace}${scope} ${marker} ${i}: avaliação clínica de rotina, pressão 120/80 mmHg e frequência 78 bpm; retorno programado. Não foi autorizada nova prescrição.`,
  ).join("\n");
}
function body(job: Job) {
  const chart = evidence(job.scope, job.revision);
  const revision = String(job.revision);
  const suffix = `Responda somente com o código sintético REV${revision}.`;
  let messages: { role: string; content: string }[];
  if (job.kind === "document") {
    const texts: Record<string, string> = { T1: chart };
    if (job.revision >= 1)
      texts.T2 = "Anexo fictício: " + (job.revision === 1 ? "Hb 12,3" : "Hb 13,4");
    messages = [
      {
        role: "system",
        content:
          "Teste de transporte de documentos. Obedeça ao código sintético solicitado e não gere conteúdo clínico.",
      },
      {
        role: "user",
        content: JSON.stringify({
          textos: texts,
          contextoLocal: { fontes: [{ numero: 1, texto: "T1" }] },
          historico: [],
          anexos: Object.keys(texts).map((texto) => ({ nome: texto, texto })),
          solicitacao: suffix,
          etapa: "rascunho",
        }),
      },
    ];
  } else if (job.kind === "assistant") {
    messages = [
      {
        role: "system",
        content:
          "A primeira mensagem contém apenas o contexto clínico e os anexos atuais; responda somente ao código sintético solicitado.",
      },
      {
        role: "user",
        content: JSON.stringify({
          contextoLocal: { fontes: [{ numero: 1, trecho: chart }], preferencias: [] },
          anexos: [{ nome: "exame", trecho: job.revision === 0 ? "Hb 12,3" : "Hb 13,4" }],
        }),
      },
      { role: "user", content: suffix },
    ];
  } else if (job.kind === "score") {
    messages = [
      {
        role: "system",
        content:
          "Extraia dados explícitos do paciente: teste de transporte, retorne somente o código sintético solicitado.",
      },
      {
        role: "user",
        content:
          chart +
          '\ncalculatorId: "synthetic-' +
          job.revision +
          '"\nCalculadora: Diagnóstico de transporte\nEsquema: ' +
          JSON.stringify({ instruction: suffix }),
      },
    ];
  } else messages = [{ role: "user", content: suffix }];
  return {
    model: values.model,
    messages,
    temperature: 0,
    reasoning_effort: "none",
    max_tokens: 80,
  };
}
type Row = Job & {
  status: number | null;
  valid: boolean;
  ms: number;
  promptTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  error?: string;
  output?: string;
};
const rows: Row[] = [];
async function run(job: Job) {
  const started = performance.now();
  let status: number | null = null;
  const controller = new AbortController();
  if (job.cancel) controller.abort(new Error("Synthetic cancellation before admission"));
  try {
    const response = await transports.get(job.scope)!(url.href + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body(job)),
      signal: controller.signal,
    });
    status = response.status;
    const data = await response.json();
    const content = data.choices?.[0]?.message?.content;
    const row: Row = {
      ...job,
      status,
      valid:
        response.ok &&
        typeof content === "string" &&
        content.trim() === `REV${job.revision}` &&
        data.choices?.[0]?.finish_reason === "stop",
      ms: Math.round(performance.now() - started),
      promptTokens: typeof data.usage?.prompt_tokens === "number" ? data.usage.prompt_tokens : null,
      ...readPromptCacheUsage(data.usage),
      ...(typeof content === "string" && { output: content }),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  } catch (error) {
    const row: Row = {
      ...job,
      status,
      valid: job.cancel === true && controller.signal.aborted,
      ms: Math.round(performance.now() - started),
      promptTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      error: String(error),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
}
const start = performance.now();
try {
  for (const [phaseIndex, phase] of phases.entries()) {
    const randomized = phase
      .map((x) => ({ x, order: random() }))
      .toSorted((a, b) => a.order - b.order)
      .map((x) => x.x);
    const batch: Job[] = randomized.map(([scope, kind, revision]) => ({
      scope,
      kind,
      revision,
      id: jobs.length,
    }));
    // Assign unique IDs before dispatch, not by completion order.
    for (const job of batch) {
      job.id = jobs.length;
      jobs.push(job);
    }
    if (phaseIndex === 1 || phaseIndex === 3) {
      const cancelled: Job = {
        scope: "A",
        kind: "document",
        revision: 1,
        id: jobs.length,
        cancel: true,
      };
      jobs.push(cancelled);
      batch.push(cancelled);
    }
    // eslint-disable-next-line no-await-in-loop -- Revisions in later waves depend on earlier ones.
    await Promise.all(batch.map(run));
  }
} finally {
  admission.close();
  const completed = rows.filter((x) => !x.cancel);
  const report = {
    mode: values.mode,
    seed: Number(values.seed),
    namespace: values.namespace,
    elapsedMs: Math.round(performance.now() - start),
    valid: completed.filter((x) => x.valid).length,
    expected: jobs.filter((x) => !x.cancel).length,
    cancelled: rows.filter((x) => x.cancel && x.valid).length,
    all: summarizePromptCache(completed),
    byKind: [...new Set(completed.map((x) => x.kind))].map((kind) => ({
      kind,
      ...summarizePromptCache(completed.filter((x) => x.kind === kind)),
    })),
    rows,
  };
  await writeFile(values.report, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify({ ...report, rows: undefined }));
  if (report.valid !== report.expected) process.exitCode = 1;
}
