// Synthetic transport-level burst; no patient data, no clinical quality claim.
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
    mode: { type: "string", default: "fifo" },
    report: { type: "string", default: "output/cache-queue.json" },
    concurrency: { type: "string", default: "1" },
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
  throw new Error("Only isolated loopback endpoints are allowed.");
if (!["fifo", "affinity"].includes(values.mode)) throw new Error("Invalid mode.");
const admission = makePrefixAdmission({
  concurrency: Number(values.concurrency),
  maxPending: 16,
  maxWaitMs: 90_000,
  maxOvertakes: values.mode === "affinity" ? 2 : 0,
});
const scopes = ["A", "B", "C"];
const transports = new Map(
  scopes.map((scope) => [
    scope,
    createLocalPrefixFetch(
      { kind: "local", baseUrl: url.href, model: values.model },
      180_000,
      fetch,
      { admission, scope },
    ),
  ]),
);
const records = new Map(
  scopes.map((scope) => [
    scope,
    {
      T1: Array.from(
        { length: 60 },
        (_, i) =>
          `Registro sintético ${scope} ${i}: paciente fictício relata cansaço; médico registrou pressão 120/80 mmHg, frequência 78 bpm e retorno programado. Não houve prescrição adicional.`,
      ).join("\n"),
    },
  ]),
);
const work = Array.from({ length: 12 }, (_, i) => ({ scope: scopes[i % 3]!, id: i }));
const started = performance.now();
const order: number[] = [];
const result = await Promise.all(
  work.map(async ({ scope, id }) => {
    const body = {
      model: values.model,
      messages: [
        {
          role: "system",
          content:
            "Teste de transporte. Responda apenas com JSON válido, com text igual a OK e sourceNumbers igual a [1].",
        },
        {
          role: "user",
          content: JSON.stringify({
            textos: records.get(scope),
            contextoLocal: { fontes: [{ numero: 1, texto: "T1" }] },
            historico: [],
            anexos: [{ nome: "laudo", texto: "T1" }],
            solicitacao: `Documento fictício ${id}`,
            etapa: "rascunho",
          }),
        },
      ],
      max_tokens: 120,
      temperature: 0,
      reasoning_effort: "none",
      response_format: { type: "json_object" },
    };
    const begin = performance.now();
    try {
      const response = await transports.get(scope)!(url.href + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      const content = data.choices?.[0]?.message?.content;
      const valid =
        response.ok &&
        typeof content === "string" &&
        data.choices?.[0]?.finish_reason === "stop" &&
        JSON.parse(content).text === "OK";
      order.push(id);
      const row = {
        id,
        scope,
        status: response.status,
        valid,
        ms: Math.round(performance.now() - begin),
        promptTokens:
          typeof data.usage?.prompt_tokens === "number" ? data.usage.prompt_tokens : null,
        ...readPromptCacheUsage(data.usage),
      };
      console.log(JSON.stringify(row));
      return row;
    } catch (error) {
      const row = {
        id,
        scope,
        status: null,
        valid: false,
        ms: Math.round(performance.now() - begin),
        promptTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        error: String(error),
      };
      console.log(JSON.stringify(row));
      return row;
    }
  }),
);
admission.close();
const report = {
  mode: values.mode,
  concurrency: Number(values.concurrency),
  elapsedMs: Math.round(performance.now() - started),
  order,
  valid: result.filter((x) => x.valid).length,
  ...summarizePromptCache(result),
  rows: result,
};
await writeFile(values.report, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
console.log(JSON.stringify({ ...report, rows: undefined }));
if (report.valid !== work.length) process.exitCode = 1;
