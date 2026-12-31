import { MockLanguageModelV4 } from "ai/test";
import { Effect, Layer } from "effect";
import { modelRegistryLayer, ScribeService, ScribeServiceLive, type ScribeInput } from "../src";

export const modelUsage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};

export const finishReason = { unified: "stop", raw: "stop" } as const;

export function textResponse(text: string) {
  return {
    content: [{ type: "text", text } as const],
    finishReason,
    usage: modelUsage,
    warnings: [],
  };
}

export function responses(...values: unknown[]) {
  return new MockLanguageModelV4({
    doGenerate: values.map((value) => textResponse(JSON.stringify(value))),
  });
}

export function draftScribe(registry: ReturnType<typeof modelRegistryLayer>, input: ScribeInput) {
  return Effect.runPromise(
    Effect.flatMap(ScribeService, (scribe) => scribe.draft(input)).pipe(
      Effect.provide(ScribeServiceLive.pipe(Layer.provide(registry))),
    ),
  );
}
