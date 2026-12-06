import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { requestObject, requestCalculatorTool } from "../src/model-output";

const make = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: "stop" },
  usage: {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 10, text: 10, reasoning: undefined },
  },
  warnings: [],
});

test("one bounded structured-output repair reuses source context without trusting malformed output", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: [make("invalid JSON"), make('{"value":42}')],
  });
  const result = await Effect.runPromise(
    requestObject(
      model,
      Schema.Struct({ value: Schema.Int }),
      "Return the explicit value.",
      "The documented value is 42.",
    ),
  );
  expect(result).toEqual({ value: 42 });
  expect(model.doGenerateCalls).toHaveLength(2);
  expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).not.toContain("invalid JSON");
});

test("native calculator tool returns the canonical tool output instead of model prose", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: [
      {
        ...make(""),
        content: [
          { type: "tool-call", toolCallId: "calc-1", toolName: "calcular", input: '{"value":42}' },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
      },
      make("The answer is 999."),
    ],
  });
  const result = await Effect.runPromise(
    requestCalculatorTool(
      model,
      Schema.Struct({ value: Schema.Int }),
      "Use the tool.",
      "Value 42.",
      ({ value }) => Effect.succeed({ result: value * 2 }),
    ),
  );
  expect(result).toEqual({ result: 84 });
  expect(model.doGenerateCalls).toHaveLength(2);
  expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain("84");
});
