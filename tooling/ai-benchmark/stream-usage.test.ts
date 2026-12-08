import { expect, test } from "bun:test";
import { observeSse } from "./stream-usage";
import { readPromptCacheUsage } from "./cache-usage";

test("stream observation preserves split UTF-8 bytes and reads terminal usage without buffering the answer", async () => {
  const text =
    'data: {"choices":[{"delta":{"content":"Olá 🩺"}}]}\r\n\r\ndata: {"usage":{"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":91}}}\n\ndata: [DONE]\n\n';
  const bytes = new TextEncoder().encode(text);
  let ended = false;
  const events: unknown[] = [];
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
      c.close();
    },
  }).pipeThrough(
    observeSse(
      (e) => events.push(e),
      () => {
        ended = true;
      },
    ),
  );
  expect(await new Response(stream).text()).toBe(text);
  expect(ended).toBe(true);
  expect(events).toHaveLength(2);
  const event = events[1];
  if (!event || typeof event !== "object") throw new Error("Missing usage event");
  expect(readPromptCacheUsage(Reflect.get(event, "usage")).cacheReadTokens).toBe(91);
});

test("malformed and truncated SSE never invent cache telemetry", async () => {
  const events: unknown[] = [];
  const text = 'data: invalid\n\ndata: {"usage":{"prompt_tokens":100}}';
  const response = new Response(text);
  expect(
    await new Response(
      response.body!.pipeThrough(
        observeSse(
          (e) => events.push(e),
          () => {},
        ),
      ),
    ).text(),
  ).toBe(text);
  expect(events).toEqual([]);
});
