import { expect, test } from "bun:test";
import { readPromptCacheUsage, summarizePromptCache } from "./cache-usage";

test("missing cache telemetry is not zero, and invalid counters are rejected", () => {
  expect(readPromptCacheUsage({ prompt_tokens: 100 })).toEqual({
    cacheReadTokens: null,
    cacheWriteTokens: null,
  });
  expect(
    readPromptCacheUsage({
      prompt_tokens: 100,
      prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
    }),
  ).toEqual({
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  expect(
    readPromptCacheUsage({
      prompt_tokens: 100,
      prompt_tokens_details: { cached_tokens: 120, cache_write_tokens: -1 },
    }),
  ).toEqual({
    cacheReadTokens: null,
    cacheWriteTokens: null,
  });
});

test("cache fraction uses only calls with comparable reported input counts", () => {
  expect(
    summarizePromptCache([
      { promptTokens: 100, cacheReadTokens: 80, cacheWriteTokens: 20 },
      { promptTokens: 100, cacheReadTokens: 0 },
      { promptTokens: 1000 },
      { promptTokens: null, cacheReadTokens: 10 },
    ]),
  ).toEqual({
    totalCalls: 4,
    readReportedCalls: 3,
    hitCalls: 2,
    comparablePromptTokens: 200,
    comparableCachedTokens: 80,
    cachedInputFraction: 0.4,
    writeReportedCalls: 1,
    writtenTokens: 20,
  });
  expect(summarizePromptCache([{ promptTokens: 100 }]).cachedInputFraction).toBeNull();
});
