import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { withModelLease } from "../src/model-registry";

test("an abandoned stream releases its model lease on request cancellation", async () => {
  const abort = new AbortController();
  const released = Promise.withResolvers<void>();
  let cancelled = false;
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
        },
        cancel() {
          cancelled = true;
        },
      }),
    }),
  });
  const leased = withModelLease(model, async (_signal, work) => {
    try {
      return await work();
    } finally {
      released.resolve();
    }
  });
  const result = await leased.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "Synthetic request" }] }],
    abortSignal: abort.signal,
  });
  abort.abort(new Error("Cancelled test"));
  await released.promise;
  expect(cancelled).toBe(true);
  const reader = result.stream.getReader();
  await expect(reader.read()).rejects.toThrow("Cancelled test");
});

test("a normally consumed model stream releases exactly once", async () => {
  let released = 0;
  const done = Promise.withResolvers<void>();
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.close();
        },
      }),
    }),
  });
  const leased = withModelLease(model, async (_signal, work) => {
    try {
      return await work();
    } finally {
      released++;
      done.resolve();
    }
  });
  const result = await leased.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "Synthetic" }] }],
  });
  const reader = result.stream.getReader();
  expect((await reader.read()).done).toBe(false);
  expect((await reader.read()).done).toBe(true);
  await done.promise;
  expect(released).toBe(1);
});
