import { Effect, Schema } from "effect";
import { AiPipelineError } from "./model-output";

export interface SystemOneNoulQuestion {
  readonly type: "noul";
  readonly instructions: string;
}

export interface SystemOneChoiceQuestion {
  readonly type: "choice";
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string>>;
}

export interface SystemOneScoreQuestion {
  readonly type: "score";
  readonly instructions: string;
  readonly criteria: readonly string[];
}

export type SystemOneQuestion =
  SystemOneNoulQuestion | SystemOneChoiceQuestion | SystemOneScoreQuestion;

export const SystemOneAnswer = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("noul"),
    noul: Schema.Finite,
  }),
  Schema.Struct({
    type: Schema.Literal("choice"),
    choice: Schema.String,
    confidence: Schema.optional(Schema.Finite),
    probabilities: Schema.optional(Schema.Record(Schema.String, Schema.Finite)),
  }),
  Schema.Struct({
    type: Schema.Literal("score"),
    score: Schema.Finite,
    confidence: Schema.optional(Schema.Finite),
    probabilities: Schema.optional(Schema.Record(Schema.String, Schema.Finite)),
  }),
]);
export type SystemOneAnswer = Schema.Schema.Type<typeof SystemOneAnswer>;

const SystemOneResponse = Schema.Struct({
  answers: Schema.Record(Schema.String, SystemOneAnswer),
});

export interface DecisionModel {
  readonly decide: (
    state: string,
    questions: Readonly<Record<string, SystemOneQuestion>>,
  ) => Effect.Effect<Readonly<Record<string, SystemOneAnswer>>, AiPipelineError>;
}

export interface LlamaSystemOneOptions {
  readonly batchSize?: number;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
  /**
   * Context window of the local llama-server (`-c`), in tokens. The state is
   * never truncated to fit: an oversized encounter fails visibly instead of
   * silently routing on a partial transcript.
   */
  readonly contextTokens?: number;
}

const decodeSystemOne = Schema.decodeUnknownSync(SystemOneResponse);

// Headroom for the server-side prompt template and the answer itself, which
// the client cannot observe.
const templateReserveTokens = 128;
const encoder = new TextEncoder();

/**
 * Conservative token estimate used only when the server cannot tokenize for
 * us. Portuguese/English clinical prose averages roughly 3.5 UTF-8 bytes per
 * BPE token; dividing by 3 overestimates typical text, so the fallback errs
 * toward refusing rather than overflowing the context.
 */
function estimateTokens(text: string): number {
  return Math.ceil(encoder.encode(text).length / 3);
}

function questionText(key: string, question: SystemOneQuestion): string {
  const criteria =
    question.type === "noul"
      ? ""
      : question.type === "score"
        ? question.criteria.join("\n")
        : Object.entries(question.criteria)
            .map(([name, description]) => `${name}: ${description}`)
            .join("\n");
  return [key, question.instructions, criteria].filter(Boolean).join("\n");
}

export function createLlamaSystemOneDecisionModel(
  baseUrl: string,
  options: LlamaSystemOneOptions = {},
): DecisionModel {
  let end = baseUrl.length;
  while (end > 0 && baseUrl.charCodeAt(end - 1) === 47) end -= 1;
  const base = baseUrl.slice(0, end);
  const endpoint = `${base}/v1/systemone`;
  const batchSize = Math.max(1, Math.min(32, options.batchSize ?? 16));
  const timeoutMs = options.timeoutMs ?? 60_000;
  const contextTokens = Math.max(256, options.contextTokens ?? 4096);
  const httpFetch = options.fetch ?? fetch;

  /**
   * Exact token count from the same loopback llama-server that will receive
   * the state, or undefined when its /tokenize route is unavailable (older
   * builds), in which case the caller falls back to the estimate above.
   */
  const countTokens = async (text: string, signal: AbortSignal): Promise<number | undefined> => {
    try {
      const response = await httpFetch(`${base}/tokenize`, {
        method: "POST",
        proxy: false,
        headers: {
          "Content-Type": "application/json",
          ...options.headers,
        },
        body: JSON.stringify({ content: text }),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(Math.min(timeoutMs, 10_000))]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      const payload: unknown = await response.json();
      if (
        typeof payload === "object" &&
        payload !== null &&
        "tokens" in payload &&
        Array.isArray(payload.tokens)
      )
        return payload.tokens.length;
      return undefined;
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  };

  return {
    decide: (state, questions) =>
      Effect.gen(function* () {
        const entries = Object.entries(questions);
        if (entries.length === 0) return {};
        // Each question is scored against the full state, so the binding
        // constraint is the state plus the largest single question.
        const largestQuestion = entries
          .map(([key, question]) => questionText(key, question))
          .reduce((largest, text) => (text.length > largest.length ? text : largest), "");
        const prompt = `${state}\n${largestQuestion}`;
        const exact = yield* Effect.tryPromise({
          try: (signal) => countTokens(prompt, signal),
          catch: () =>
            new AiPipelineError({
              message: "Falha ao consultar o modelo local de decisão.",
            }),
        });
        const tokens = (exact ?? estimateTokens(prompt)) + templateReserveTokens;
        if (tokens > contextTokens) {
          return yield* new AiPipelineError({
            message:
              `O contexto deste atendimento excede o limite de ${contextTokens.toLocaleString("pt-BR")} tokens ` +
              "do modelo local de decisão (d1-2B). A seleção automática foi interrompida sem " +
              "truncar o texto; escolha a calculadora ou o protocolo manualmente.",
          });
        }
        const combined: Record<string, SystemOneAnswer> = {};
        for (let offset = 0; offset < entries.length; offset += batchSize) {
          const chunk = Object.fromEntries(entries.slice(offset, offset + batchSize));
          const answers = yield* Effect.tryPromise({
            try: async (signal) => {
              const response = await httpFetch(endpoint, {
                method: "POST",
                proxy: false,
                headers: {
                  "Content-Type": "application/json",
                  ...options.headers,
                },
                body: JSON.stringify({ state, questions: chunk }),
                redirect: "error",
                signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
              });
              if (!response.ok) {
                await response.body?.cancel();
                throw new Error(`HTTP ${response.status}`);
              }
              return decodeSystemOne(await response.json()).answers;
            },
            catch: () =>
              new AiPipelineError({
                message: "Falha ao consultar o modelo local de decisão.",
              }),
          });
          Object.assign(combined, answers);
        }
        return combined;
      }),
  };
}

export function noulProbability(
  answers: Readonly<Record<string, SystemOneAnswer>>,
  key: string,
): number {
  const answer = answers[key];
  return answer?.type === "noul" ? answer.noul : 0;
}
