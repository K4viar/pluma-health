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
    beforeSend?: (signal: AbortSignal) => Promise<void>,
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

export const D1_CONTEXT_TOKENS = 4096;

const decodeSystemOne = Schema.decodeUnknownSync(SystemOneResponse);

// Empirical llama-server `/v1/systemone` prompt framing adds `4 + 16 * N`
// tokens above `tokens(state) + sum(tokens(question_i))` for `noul` batches.
// Keep conservative headroom above that exact curve to cover `choice`/`score`
// criteria framing and answer tokens without ever overflowing `-ub` / `-c`.
const baseTemplateReserveTokens = 64;
const perQuestionReserveTokens = 32;
const encoder = new TextEncoder();

/**
 * Conservative token estimate used only when `/tokenize` is not exposed by
 * the server. Numeric labs, dates and XML tags can tokenize at ~2 UTF-8 bytes
 * per token, so dividing by 2 errs toward refusing rather than overflowing.
 */
function estimateTokens(text: string): number {
  return Math.ceil(encoder.encode(text).length / 2);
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
  // 24 covers all 17 clinical categories in a single prefill pass when the
  // context budget allows; longer consultations dynamically split into smaller
  // batches so they never exceed `-ub` / `-c`.
  const maxBatchSize = Math.max(1, Math.min(32, options.batchSize ?? 24));
  const timeoutMs = options.timeoutMs ?? 60_000;
  const rawContextTokens = options.contextTokens ?? D1_CONTEXT_TOKENS;
  if (
    !Number.isSafeInteger(rawContextTokens) ||
    rawContextTokens < 256 ||
    rawContextTokens > 131_072
  ) {
    throw new RangeError(
      `contextTokens inválido para d1-2B (${String(rawContextTokens)}); informe um inteiro entre 256 e 131072.`,
    );
  }
  const contextTokens = rawContextTokens;
  const httpFetch = options.fetch ?? fetch;
  // Static public question prompts are identical across encounters on the same
  // llama-server instance; cache their exact /tokenize lengths (bounded) while
  // always tokenizing clinical `state` fresh on every call.
  const maxQuestionTokenCache = 512;
  const questionTokenCache = new Map<string, number>();
  const rememberQuestionTokens = (text: string, tokens: number) => {
    if (questionTokenCache.has(text)) return;
    if (questionTokenCache.size >= maxQuestionTokenCache) {
      const oldest = questionTokenCache.keys().next().value;
      if (oldest !== undefined) questionTokenCache.delete(oldest);
    }
    questionTokenCache.set(text, tokens);
  };

  /**
   * Exact token count from the same loopback llama-server, or undefined only
   * when `/tokenize` is absent (404/405/501). Real server/auth/network errors
   * throw immediately instead of silently falling back and stalling on inference.
   */
  const countTokens = async (
    text: string,
    signal: AbortSignal,
    beforeSend?: (signal: AbortSignal) => Promise<void>,
  ): Promise<number | undefined> => {
    await beforeSend?.(signal);
    const response = await httpFetch(`${base}/tokenize`, {
      method: "POST",
      proxy: false,
      headers: {
        "Content-Type": "application/json",
        ...options.headers,
      },
      body: JSON.stringify({ content: text, add_special: true, parse_special: false }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(Math.min(timeoutMs, 10_000))]),
    });
    if (response.status === 404 || response.status === 405 || response.status === 501) {
      await response.body?.cancel();
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    const payload: unknown = await response.json();
    if (
      typeof payload === "object" &&
      payload !== null &&
      "tokens" in payload &&
      Array.isArray(payload.tokens)
    )
      return payload.tokens.length;
    throw new Error("Invalid /tokenize response");
  };

  return {
    decide: (state, questions, beforeSend) =>
      Effect.gen(function* () {
        const entries = Object.entries(questions);
        if (entries.length === 0) return {};
        const measuredState = yield* Effect.tryPromise({
          try: (signal) => countTokens(state, signal, beforeSend),
          catch: () =>
            new AiPipelineError({
              message: "Falha ao consultar o modelo local de decisão.",
            }),
        });
        const useTokenize = measuredState !== undefined;
        const stateTokens = measuredState ?? estimateTokens(state);
        const sizedEntries = yield* Effect.tryPromise({
          try: async (signal) => {
            const measured: Array<{
              readonly key: string;
              readonly question: SystemOneQuestion;
              readonly tokens: number;
            }> = [];
            for (const [key, question] of entries) {
              const text = questionText(key, question);
              let exact: number | undefined;
              if (useTokenize) {
                const cached = questionTokenCache.get(text);
                if (cached !== undefined) {
                  exact = cached;
                } else {
                  // eslint-disable-next-line no-await-in-loop -- Tokenize on the loopback server sequentially to keep request order deterministic.
                  exact = await countTokens(text, signal, beforeSend);
                  if (exact !== undefined) rememberQuestionTokens(text, exact);
                }
              }
              measured.push({ key, question, tokens: exact ?? estimateTokens(text) });
            }
            return measured;
          },
          catch: () =>
            new AiPipelineError({
              message: "Falha ao consultar o modelo local de decisão.",
            }),
        });
        const maxSingleQuestionTokens = sizedEntries.reduce(
          (max, entry) => (entry.tokens > max ? entry.tokens : max),
          0,
        );
        if (
          stateTokens +
            maxSingleQuestionTokens +
            baseTemplateReserveTokens +
            perQuestionReserveTokens >
          contextTokens
        ) {
          return yield* new AiPipelineError({
            message:
              `O contexto deste atendimento excede o limite de ${contextTokens.toLocaleString("pt-BR")} tokens ` +
              "do modelo local de decisão (d1-2B). A seleção automática foi interrompida sem " +
              "truncar o texto; escolha a calculadora ou o protocolo manualmente.",
          });
        }
        // Pack questions dynamically within the exact `-c` / `-ub` token budget
        // so short consultations run in one fast batch while long consultations
        // split cleanly instead of overflowing `/v1/systemone`.
        const batches: Array<Record<string, SystemOneQuestion>> = [];
        let currentBatch: Record<string, SystemOneQuestion> = {};
        let currentCount = 0;
        let currentQuestionTokens = 0;
        for (const entry of sizedEntries) {
          const nextCount = currentCount + 1;
          const nextTotal =
            stateTokens +
            currentQuestionTokens +
            entry.tokens +
            baseTemplateReserveTokens +
            perQuestionReserveTokens * nextCount;
          if (currentCount > 0 && (currentCount >= maxBatchSize || nextTotal > contextTokens)) {
            batches.push(currentBatch);
            currentBatch = {};
            currentCount = 0;
            currentQuestionTokens = 0;
          }
          currentBatch[entry.key] = entry.question;
          currentCount += 1;
          currentQuestionTokens += entry.tokens;
        }
        if (currentCount > 0) batches.push(currentBatch);

        const combined: Record<string, SystemOneAnswer> = {};
        for (const chunk of batches) {
          const answers = yield* Effect.tryPromise({
            try: async (signal) => {
              await beforeSend?.(signal);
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
