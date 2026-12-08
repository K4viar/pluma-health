// OpenAI-compatible usage: prompt_tokens includes cached prompt tokens.
const tokenCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function member(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

export function readPromptCacheUsage(usage: unknown) {
  const prompt = tokenCount(member(usage, "prompt_tokens"));
  const details = member(usage, "prompt_tokens_details");
  const read = tokenCount(member(details, "cached_tokens"));
  const write = tokenCount(member(details, "cache_write_tokens"));
  const validRead = read !== null && (prompt === null || read <= prompt) ? read : null;
  const validWrite = write !== null && (prompt === null || write <= prompt) ? write : null;
  return { cacheReadTokens: validRead, cacheWriteTokens: validWrite };
}

export function summarizePromptCache(
  calls: readonly {
    promptTokens: number | null;
    cacheReadTokens?: number | null | undefined;
    cacheWriteTokens?: number | null | undefined;
  }[],
) {
  let comparablePromptTokens = 0;
  let comparableCachedTokens = 0;
  let readReportedCalls = 0;
  let hitCalls = 0;
  let writeReportedCalls = 0;
  let writtenTokens = 0;
  for (const call of calls) {
    const read = tokenCount(call.cacheReadTokens);
    const prompt = tokenCount(call.promptTokens);
    const write = tokenCount(call.cacheWriteTokens);
    if (write !== null) {
      writeReportedCalls++;
      writtenTokens += write;
    }
    if (read === null || (prompt !== null && read > prompt)) continue;
    readReportedCalls++;
    if (read > 0) hitCalls++;
    if (prompt !== null) {
      comparablePromptTokens += prompt;
      comparableCachedTokens += read;
    }
  }
  return {
    totalCalls: calls.length,
    readReportedCalls,
    hitCalls,
    comparablePromptTokens,
    comparableCachedTokens,
    cachedInputFraction:
      comparablePromptTokens > 0 ? comparableCachedTokens / comparablePromptTokens : null,
    writeReportedCalls,
    writtenTokens,
  };
}
