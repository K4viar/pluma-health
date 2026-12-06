import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { requestObject, requestCalculatorTool, requestCalculatorTools } from "../src/model-output";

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
  expect(model.doGenerateCalls).toHaveLength(1);
});

test("one model turn can execute multiple allowlisted tools without a follow-up completion", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: [
      {
        ...make(""),
        content: [
          { type: "tool-call", toolCallId: "a", toolName: "curb_65", input: '{"value":42}' },
          { type: "tool-call", toolCallId: "b", toolName: "gcs", input: '{"value":5}' },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
      },
    ],
  });
  const result = await Effect.runPromise(
    requestCalculatorTools(
      model,
      Schema.Struct({ value: Schema.Int }),
      "Use both.",
      "Synthetic context.",
      [
        { name: "curb_65", description: "A", execute: ({ value }) => Effect.succeed(value) },
        { name: "gcs", description: "B", execute: ({ value }) => Effect.succeed(value * 2) },
      ],
    ),
  );
  expect([...result.entries()].toSorted(([a], [b]) => a.localeCompare(b))).toEqual([
    ["curb_65", 42],
    ["gcs", 10],
  ]);
  expect(model.doGenerateCalls).toHaveLength(1);
});
