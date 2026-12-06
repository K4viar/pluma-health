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
}

const decodeSystemOne = Schema.decodeUnknownSync(SystemOneResponse);

export function createLlamaSystemOneDecisionModel(
  baseUrl: string,
  options: LlamaSystemOneOptions = {},
): DecisionModel {
  let end = baseUrl.length;
  while (end > 0 && baseUrl.charCodeAt(end - 1) === 47) end -= 1;
  const endpoint = `${baseUrl.slice(0, end)}/v1/systemone`;
  const batchSize = Math.max(1, Math.min(32, options.batchSize ?? 8));
  const timeoutMs = options.timeoutMs ?? 60_000;
  const httpFetch = options.fetch ?? fetch;

  return {
    decide: (state, questions) =>
      Effect.gen(function* () {
        const entries = Object.entries(questions);
        if (entries.length === 0) return {};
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
