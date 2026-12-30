import { expect, test } from "bun:test";
import { CalculatorError } from "@pluma/medcalc-core";
import { MockLanguageModelV4 } from "ai/test";
import { Cause, Effect, Exit, Schema } from "effect";
import { AiPipelineError, requestObject, requestCalculatorTool } from "../src/model-output";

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

test("experimental initial reasoning is not retained on schema repair", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: [make("invalid JSON"), make('{"value":42}')],
  });
  expect(
    await Effect.runPromise(
      requestObject(
        model,
        Schema.Struct({ value: Schema.Int }),
        "Return the explicit value.",
        "The documented value is 42.",
        { initialReasoning: "none" },
      ),
    ),
  ).toEqual({ value: 42 });
  expect(model.doGenerateCalls[0]?.reasoning).toBe("none");
  expect(model.doGenerateCalls[1]?.reasoning).not.toBe("none");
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

test("native calculator tool propagates typed execute failures without masking them", async () => {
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
  const failure = new CalculatorError({
    code: "engine_unavailable",
    reason: "Motor nativo recusou a entrada.",
  });
  const exit = await Effect.runPromiseExit(
    requestCalculatorTool(
      model,
      Schema.Struct({ value: Schema.Int }),
      "Use the tool.",
      "Value 42.",
      () => Effect.fail(failure),
    ),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  if (Exit.isFailure(exit)) {
    const error = Cause.findError(exit.cause);
    expect(error._tag).toBe("Success");
    if (error._tag === "Success") {
      expect(error.success).toBeInstanceOf(CalculatorError);
      expect(error.success).toEqual(failure);
    }
  }

  const missingToolCall = new MockLanguageModelV4({
    doGenerate: [make("sem ferramenta"), make("ainda sem ferramenta")],
  });
  const missingExit = await Effect.runPromiseExit(
    requestCalculatorTool(
      missingToolCall,
      Schema.Struct({ value: Schema.Int }),
      "Use the tool.",
      "Value 42.",
      ({ value }) => Effect.succeed(value),
    ),
  );
  expect(Exit.isFailure(missingExit)).toBe(true);
  if (Exit.isFailure(missingExit)) {
    const error = Cause.findError(missingExit.cause);
    expect(error._tag).toBe("Success");
    if (error._tag === "Success") expect(error.success).toBeInstanceOf(AiPipelineError);
  }
});

test("native calculator tool performs one bounded schema-repair retry and preserves typed execute failures without retrying", async () => {
  const repaired = new MockLanguageModelV4({
    doGenerate: [
      {
        ...make(""),
        content: [
          {
            type: "tool-call",
            toolCallId: "calc-bad",
            toolName: "calcular",
            input: '{"value":"not-an-int"}',
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
      },
      {
        ...make(""),
        content: [
          { type: "tool-call", toolCallId: "calc-ok", toolName: "calcular", input: '{"value":7}' },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
      },
    ],
  });
  const value = await Effect.runPromise(
    requestCalculatorTool(
      repaired,
      Schema.Struct({ value: Schema.Int }),
      "Use the tool.",
      "Value 7.",
      ({ value: n }) => Effect.succeed(n * 3),
    ),
  );
  expect(value).toBe(21);
  expect(repaired.doGenerateCalls).toHaveLength(2);
});
