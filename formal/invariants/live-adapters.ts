import { UuidString } from "@pluma/contracts/schema";
import {
  modelRegistryLayer,
  ScorePipeline,
  scorePipelineLayer,
  ScribeService,
  ScribeServiceLive,
  withZdrTextPolicy,
} from "@pluma/ai-pipeline";
import { TranscriptTurnId } from "@pluma/contracts";
import { createNativeLeanEngineAdapter } from "@pluma/medcalc-core/lean/native";
import { evaluateProtocol } from "@pluma/rx-protocols";
import { APICallError, generateText, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Layer, Schema } from "effect";
import { checkBoundaries, proposalContext } from "./check";
import { RetryableTransportFailure } from "./inv-04-cloud-zdr-deid";
import type { LiveScoreEvaluate } from "./inv-03-tristate-missing";
import type { LiveInvariantAdapters } from "./verify";
import { approvalScoreReplies, verifyLiveApproval } from "./live-approval";

const scribeLayer = ScribeServiceLive.pipe(Layer.provide(modelRegistryLayer({})));
const finishReason = { unified: "stop", raw: "stop" } as const;
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};

function textResponse(text: string) {
  return { content: [{ type: "text", text } as const], finishReason, usage, warnings: [] };
}

const decodeEcho = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ prompt: Schema.String })),
);

const liveInvariantAdapters = {
  checkBoundaries,
  approvalTrace: (check) =>
    verifyLiveApproval(check, {
      models: {
        models: {
          score_extractor: new MockLanguageModelV4({
            doGenerate: [...approvalScoreReplies, ...approvalScoreReplies].map((reply) =>
              textResponse(JSON.stringify(reply)),
            ),
          }),
          rx_selector: new MockLanguageModelV4({
            doGenerate: async ({ prompt }) =>
              textResponse(
                JSON.stringify({
                  ids: [
                    prompt.some((message) => {
                      const text =
                        typeof message.content === "string"
                          ? message.content
                          : message.content
                              .map((part) => (part.type === "text" ? part.text : ""))
                              .join("\n");
                      return text.includes("Tarefa: Selecione IDs de grupos");
                    })
                      ? "outpatient:pneumologia"
                      : "crise-asmatica",
                  ],
                }),
              ),
          }),
        },
      },
    }),
  scribeMerge: ({ field, manual, structured, transcript }) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const scribe = yield* ScribeService;
        const draft = yield* scribe.draft({
          ...proposalContext,
          manualSections: manual === undefined ? {} : { [field]: manual },
          structuredChartSections: structured ? { [field]: structured.value } : {},
          transcriptTurns: transcript
            ? [
                {
                  section: field,
                  turnId: TranscriptTurnId.make(transcript.sourceId),
                  text: transcript.value,
                  startedAtMs: 0,
                },
              ]
            : [],
        });
        return { value: draft.sections[field], conflicts: draft.conflicts };
      }).pipe(Effect.provide(scribeLayer)),
    ),
  zdrWrap: async ({ provider, allowlist, path, prompt, identifiers, deidentifier }, transport) => {
    const echo = (outbound: string) => {
      try {
        const response = transport({
          url: provider.baseUrl,
          body: JSON.stringify({ prompt: outbound }),
        });
        return decodeEcho(response.body).prompt + response.suffix;
      } catch (error) {
        if (!(error instanceof RetryableTransportFailure)) throw error;
        throw new APICallError({
          message: "Synthetic transient failure",
          url: provider.baseUrl,
          requestBodyValues: undefined,
          isRetryable: true,
        });
      }
    };
    const transportModel = new MockLanguageModelV4({
      doGenerate: async ({ prompt: promptLocal }) => {
        const [message] = promptLocal;
        if (message?.role !== "user") throw new Error("Expected one user message");
        const [part] = message.content;
        if (part?.type !== "text") throw new Error("Expected text");
        return textResponse(echo(part.text));
      },
      doStream: async ({ prompt: promptLocal2 }) => {
        const [message] = promptLocal2;
        if (message?.role !== "user") throw new Error("Expected one user message");
        const [part] = message.content;
        if (part?.type !== "text") throw new Error("Expected text");
        const text = echo(part.text);
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "text-start", id: "echo" });
              const tokenStart = text.indexOf("[PII_");
              const chunks =
                tokenStart === -1
                  ? [text]
                  : [text.slice(0, tokenStart + 2), text.slice(tokenStart + 2)];
              for (const delta of chunks) {
                controller.enqueue({ type: "text-delta", id: "echo", delta });
              }
              controller.enqueue({ type: "text-end", id: "echo" });
              controller.enqueue({ type: "finish", finishReason, usage });
              controller.close();
            },
          }),
        };
      },
    });
    const patientId = identifiers.find(
      ({ category, originalValue }) =>
        category === "record_id" && Schema.is(UuidString)(originalValue),
    )?.originalValue;
    const deidentifierModel = new MockLanguageModelV4({
      doGenerate: async () => {
        if (deidentifier === "failed") throw new Error("Synthetic local failure");
        if (deidentifier === "invalid_json") return textResponse("invalid JSON");
        const entities =
          deidentifier === "missed_name"
            ? []
            : identifiers.map(({ originalValue, category }) => ({ text: originalValue, category }));
        return textResponse(JSON.stringify({ entities }));
      },
    });
    const model =
      provider.kind === "local"
        ? transportModel
        : withZdrTextPolicy(transportModel, provider, {
            ...(deidentifier !== "missing" && { deidentifierModel }),
            allowlist: allowlist.map(
              ({
                providerId,
                zdrAllowlistId,
                baseUrl,
                model: modelLocal,
                directTextCredentialRef,
              }) => ({
                id: zdrAllowlistId,
                providerId,
                baseUrl,
                models: [modelLocal],
                ...(directTextCredentialRef && { directTextCredentialRef }),
              }),
            ),
            contextPii: {
              patientNames: identifiers
                .filter(({ category }) => category === "name")
                .map(({ originalValue }) => originalValue),
              ...(patientId && { patientIdentifiers: { patientId } }),
            },
          });
    const options = { model, prompt, maxRetries: path === "retry" ? 1 : 0 };
    if (path === "stream") {
      const result = streamText(options);
      const chunks: string[] = [];
      for await (const chunk of result.textStream) chunks.push(chunk);
      return chunks.join("");
    }
    const result = await generateText({
      ...options,
      ...(path === "raw" && { providerOptions: { fixture: { raw: true } } }),
    });
    return result.text;
  },
  liveRxEvaluate: (input) => Effect.runPromise(evaluateProtocol(input)),
} satisfies LiveInvariantAdapters;

function scoreEvaluator(
  native: ReturnType<typeof createNativeLeanEngineAdapter>,
): LiveScoreEvaluate {
  return ({ fields, observeLean }) => {
    const source = Object.entries(fields).flatMap(([field, value]) => {
      if (value.state === "Missing") return [];
      const excerpt = value.state === "ExplicitlyDenied" ? `Nega ${field}.` : `Relata ${field}.`;
      return [
        {
          field,
          state: value.state,
          ...(value.state === "Confirmed" && { value: value.value }),
          excerpt,
          sourceIndex: 0,
        },
      ];
    });
    const model = new MockLanguageModelV4({
      doGenerate: [textResponse(JSON.stringify({ fields: source }))],
    });
    const layer = scorePipelineLayer({
      ...native,
      evaluate: (id, input, options) => {
        observeLean(input);
        return native.evaluate(id, input, options);
      },
    }).pipe(Layer.provide(modelRegistryLayer({}, { models: { score_extractor: model } })));
    return Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const [card] = yield* score.extractCalculators(
          {
            ...proposalContext,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note",
                text: ["Avaliação CAGE.", ...source.map(({ excerpt }) => excerpt)].join("\n"),
              },
            ],
          },
          ["cage"],
        );
        if (!card) return yield* Effect.fail(new Error("CAGE card missing"));
        return card;
      }).pipe(Effect.provide(layer)),
    );
  };
}

export async function withLiveInvariantAdapters<T>(
  verify: (adapters: LiveInvariantAdapters) => Promise<T>,
): Promise<T> {
  const native = createNativeLeanEngineAdapter();
  try {
    return await verify({ ...liveInvariantAdapters, liveScoreEvaluate: scoreEvaluator(native) });
  } finally {
    await native.dispose?.();
  }
}
