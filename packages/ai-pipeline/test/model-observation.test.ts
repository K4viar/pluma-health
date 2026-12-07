import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { generateText, streamText } from "ai";
import { withModelObservation, type ModelObservation } from "../src/model-registry";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const finishReason = { unified: "stop" as const, raw: "stop" };
const secret = "SYNTHETIC_PRIVATE_SENTINEL";
test("model observations contain only role, backend, elapsed time, and token counts", async () => {
  const observations: ModelObservation[] = [];
  const base = new MockLanguageModelV4({
    doGenerate: [{ content: [{ type: "text", text: secret }], usage, finishReason, warnings: [] }],
  });
  const model = withModelObservation(base, "scribe", "local", (x) => observations.push(x));
  expect((await generateText({ model, prompt: secret })).text).toBe(secret);
  expect(observations).toHaveLength(1);
  expect(observations[0]).toMatchObject({
    role: "scribe",
    backend: "local",
    success: true,
    inputTokens: 10,
    outputTokens: 5,
  });
  expect(JSON.stringify(observations)).not.toContain(secret);
});
test("streaming observation measures completion once without altering chunks", async () => {
  const observations: ModelObservation[] = [];
  const base = new MockLanguageModelV4({
    doStream: {
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "1" });
          controller.enqueue({ type: "text-delta", id: "1", delta: secret });
          controller.enqueue({ type: "text-end", id: "1" });
          controller.enqueue({ type: "finish", finishReason, usage });
          controller.close();
        },
      }),
    },
  });
  const model = withModelObservation(base, "scribe", "cloud", (x) => observations.push(x));
  expect(await streamText({ model, prompt: secret }).text).toBe(secret);
  expect(observations).toHaveLength(1);
  expect(observations[0]).toMatchObject({ success: true, inputTokens: 10, outputTokens: 5 });
  expect(JSON.stringify(observations)).not.toContain(secret);
});
test("model errors and observer failures never change the model's behavior", async () => {
  const observations: ModelObservation[] = [];
  const base = new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error(secret);
    },
  });
  const model = withModelObservation(base, "scribe", "local", (x) => {
    observations.push(x);
    throw new Error("observer");
  });
  await expect(generateText({ model, prompt: secret, maxRetries: 0 })).rejects.toThrow(secret);
  expect(observations).toHaveLength(1);
  expect(observations[0]?.success).toBe(false);
  expect(JSON.stringify(observations)).not.toContain(secret);
});
