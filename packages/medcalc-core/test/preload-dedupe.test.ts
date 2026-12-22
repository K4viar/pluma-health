import { expect, test } from "bun:test";
import { evaluateLeanEnvelope, preloadLeanEngine } from "../src/lean/index";
import type { ClinicalEngineAdapter } from "../src/lean/types";

function fakeAdapter(
  preload: () => Promise<void>,
  evaluate: () => Promise<unknown> = async () => ({}),
): ClinicalEngineAdapter {
  return {
    runtime: "lean-native",
    preload,
    evaluate,
    getCalculatorSpec: async () => null,
  };
}

test("concurrent and repeated preloads share one engine health call", async () => {
  let calls = 0;
  const adapter = fakeAdapter(async () => {
    calls += 1;
  });
  await Promise.all([
    preloadLeanEngine(undefined, adapter),
    preloadLeanEngine(undefined, adapter),
    preloadLeanEngine(undefined, adapter),
  ]);
  await preloadLeanEngine(undefined, adapter);
  expect(calls).toBe(1);
});

test("a failed preload is not cached and the next mount retries", async () => {
  let calls = 0;
  const adapter = fakeAdapter(async () => {
    calls += 1;
    if (calls === 1) throw new Error("synthetic engine unavailable");
  });
  await expect(preloadLeanEngine(undefined, adapter)).rejects.toThrow(
    "synthetic engine unavailable",
  );
  await preloadLeanEngine(undefined, adapter);
  expect(calls).toBe(2);
});

test("an engine evaluation failure invalidates the cached preload", async () => {
  let calls = 0;
  const adapter = fakeAdapter(
    async () => {
      calls += 1;
    },
    async () => {
      throw new Error("synthetic evaluation failure");
    },
  );
  await preloadLeanEngine(undefined, adapter);
  expect(calls).toBe(1);
  await expect(evaluateLeanEnvelope("sofa", {}, undefined, adapter)).rejects.toThrow(
    "synthetic evaluation failure",
  );
  await preloadLeanEngine(undefined, adapter);
  expect(calls).toBe(2);
});
