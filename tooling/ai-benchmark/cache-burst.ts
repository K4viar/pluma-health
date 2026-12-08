// Synthetic transport stress test. No vault, no patient data, no clinical quality claim.
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createLocalPrefixFetch } from "../../packages/ai-pipeline/src/local-prefix-cache";
import { readPromptCacheUsage, summarizePromptCache } from "./cache-usage";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    "base-url": { type: "string", default: "http://127.0.0.1:11234/v1" },
    model: { type: "string", default: "inkling-2-mini-sq-10" },
    report: { type: "string", default: "output/ai-cache-burst.json" },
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
  throw new Error("This diagnostic accepts only an isolated IPv4 loopback endpoint.");
const model = values.model;
const send = createLocalPrefixFetch({ kind: "local", baseUrl: url.href, model }, 180_000);
type Message = { role: "system" | "user" | "assistant"; content: string };
type Metric = {
  scenario: string;
  operation: string;
  status: number | null;
  promptTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  ms: number;
  finish: string | null;
  error?: string;
};
const metrics: Metric[] = [];
const summarize = () => ({
  all: summarizePromptCache(metrics),
  scenarios: [...new Set(metrics.map((x) => x.scenario))].map((scenario) => {
    const calls = metrics.filter((x) => x.scenario === scenario);
    return {
      scenario,
      ...summarizePromptCache(calls),
      failures: calls.filter((x) => x.status !== 200 || x.error).length,
    };
  }),
});
async function ask(
  scenario: string,
  operation: string,
  messages: Message[],
  structured = false,
): Promise<Message> {
  const start = performance.now();
  const metric: Metric = {
    scenario,
    operation,
    status: null,
    promptTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    ms: 0,
    finish: null,
  };
  metrics.push(metric);
  try {
    const response = await send(url.href + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0,
        reasoning_effort: "none",
        max_tokens: 160,
        ...(structured && { response_format: { type: "json_object" } }),
      }),
    });
    metric.status = response.status;
    const json = await response.json();
    if (!response.ok) throw new Error("HTTP " + response.status);
    metric.promptTokens =
      typeof json.usage?.prompt_tokens === "number" ? json.usage.prompt_tokens : null;
    Object.assign(metric, readPromptCacheUsage(json.usage));
    metric.finish = json.choices?.[0]?.finish_reason ?? null;
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim() || metric.finish !== "stop")
      throw new Error("No completed response");
    return { role: "assistant", content };
  } catch (e) {
    metric.error = e instanceof Error ? e.message : String(e);
    throw e;
  } finally {
    metric.ms = Math.round(performance.now() - start);
    console.log(JSON.stringify(metric));
  }
}
function evidence(scope: string, count = 115) {
  return Array.from(
    { length: count },
    (_, i) =>
      `Registro sintético ${scope} ${i}: o paciente fictício relata cansaço ao final da tarde; exames foram revisados pelo médico. Frequência cardíaca 78 bpm, pressão 120/80 mmHg. Nenhuma conduta adicional foi autorizada.`,
  ).join("\n");
}
function chat(scope: string): Message[] {
  return [
    {
      role: "system",
      content: "Este é um teste sintético de transporte. Responda apenas OK, sem explicação.",
    },
    { role: "user", content: evidence(scope) + "\nResponda OK." },
  ];
}
async function turn(scenario: string, scope: string, history: Message[], followup?: string) {
  if (followup) history.push({ role: "user", content: followup });
  history.push(await ask(scenario, scope, history));
}
function document(scope: string, action: string, revised = false): Message[] {
  const texts = { T1: evidence(scope, 85), T2: evidence(scope + "-anexo", 40) };
  if (revised) texts.T2 += "\nCorreção registrada: frequência cardíaca 82 bpm.";
  return [
    {
      role: "system",
      content:
        "Teste sintético de transporte de documentos. Retorne somente JSON com text igual a OK e sourceNumbers igual a [1].",
    },
    {
      role: "user",
      content: JSON.stringify({
        textos: texts,
        contextoLocal: { fontes: [{ numero: 1, texto: "T1" }] },
        historico: [],
        anexos: [{ nome: "laudo", texto: "T2" }],
        solicitacao: action,
        etapa: "rascunho",
      }),
    },
  ];
}
try {
  // Alternating between two live chats, and interrupting them with small side requests.
  const a = chat("alternating-A"),
    b = chat("alternating-B");
  await turn("alternating", "A-first", a);
  await turn("alternating", "B-first", b);
  for (let i = 0; i < 3; i++) {
    // eslint-disable-next-line no-await-in-loop -- The workload intentionally separates dependent rounds.
    await ask("alternating", "short-side-" + i, [{ role: "user", content: "Responda OK." }]);
    // eslint-disable-next-line no-await-in-loop -- The workload intentionally separates dependent rounds.
    await turn("alternating", "A-" + i, a, "Continue: responda OK.");
    // eslint-disable-next-line no-await-in-loop -- The workload intentionally separates dependent rounds.
    await turn("alternating", "B-" + i, b, "Continue: responda OK.");
  }
  // Different document requests share the exact attachment dictionary. A corrected
  // attachment must invalidate its changed prefix rather than return a stale result.
  for (const [i, action] of [
    "Atestado",
    "Receita",
    "Encaminhamento",
    "Pedido de exame",
    "Relatório",
  ].entries())
    // eslint-disable-next-line no-await-in-loop -- The workload intentionally separates dependent rounds.
    await ask("documents", "document-" + i, document("documents", action), true);
  await ask(
    "documents",
    "edited-attachment",
    document("documents", "Relatório atualizado", true),
    true,
  );
  await ask("documents", "followup-edited", document("documents", "Revisar relatório", true), true);

  // Simultaneous independent requests; no artificial repeats or retries.
  const x = chat("burst-X"),
    y = chat("burst-Y");
  await Promise.allSettled([turn("burst", "X-first", x), turn("burst", "Y-first", y)]);
  for (let i = 0; i < 2; i++)
    // eslint-disable-next-line no-await-in-loop -- The workload intentionally separates dependent rounds.
    await Promise.allSettled([
      turn("burst", "X-" + i, x, "Continue: responda OK."),
      turn("burst", "Y-" + i, y, "Continue: responda OK."),
      ask("burst", "side-" + i, [{ role: "user", content: "Responda OK." }]),
    ]);
} finally {
  const result = { ...summarize(), metrics };
  await writeFile(values.report, JSON.stringify(result, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify(summarize()));
}
