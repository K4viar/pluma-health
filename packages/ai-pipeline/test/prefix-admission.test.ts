import { expect, test } from "bun:test";
import { admittedResponse, makePrefixAdmission } from "../src/prefix-admission";

const make = (concurrency = 1) =>
  makePrefixAdmission({
    concurrency,
    maxPending: 8,
    maxWaitMs: 1000,
    maxOvertakes: 2,
  });

test("matching pending work is favored, but FIFO waiters cannot starve", async () => {
  const queue = make();
  const active = await queue.acquire("a");
  const seen: string[] = [];
  const request = (group: string, label: string) =>
    queue.acquire(group).then((release) => {
      seen.push(label);
      return release;
    });
  const b = request("b", "b");
  const a1 = request("a", "a1");
  const a2 = request("a", "a2");
  const a3 = request("a", "a3");
  active();
  (await a1)();
  (await a2)();
  (await b)();
  (await a3)();
  expect(seen).toEqual(["a1", "a2", "b", "a3"]);
  queue.close();
});

test("exact scopes produce distinct opaque keys and no shared clinical response", () => {
  const queue = make();
  const first = queue.key("scope-a", "prefix");
  expect(first).toMatch(/^[a-f0-9]{64}$/u);
  expect(queue.key("scope-a", "prefix")).toBe(first);
  expect(queue.key("scope-b", "prefix")).not.toBe(first);
  expect(queue.key("scope-a", "prefix changed")).not.toBe(first);
  queue.close();
});

test("queued cancellation removes only the cancelled request, release is idempotent", async () => {
  const queue = make();
  const first = await queue.acquire("a");
  const c = new AbortController();
  const cancelled = queue.acquire("a", c.signal);
  const checked = cancelled.catch((error) => error);
  const next = queue.acquire("b");
  c.abort(new Error("cancelled"));
  expect(await checked).toEqual(new Error("cancelled"));
  first();
  first();
  (await next)();
  queue.close();
});

test("bounded queue and timeout fail without calling provider", async () => {
  const queue = makePrefixAdmission({ concurrency: 1, maxPending: 1, maxWaitMs: 10 });
  const first = await queue.acquire("a");
  let sent = 0;
  const pending = admittedResponse(queue, "a", undefined, async () => {
    sent++;
    return Response.json({});
  });
  const checked = pending.catch((error) => error);
  await expect(queue.acquire("b")).rejects.toThrow("full");
  expect(await checked).toEqual(new Error("Local inference queue wait expired."));
  expect(sent).toBe(0);
  first();
  queue.close();
});

test("stream keeps its permit until consumption or cancellation", async () => {
  const queue = make();
  let upstreamCancelled = false;
  const response = await admittedResponse(
    queue,
    "a",
    undefined,
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode("Olá"));
          },
          cancel() {
            upstreamCancelled = true;
          },
        }),
      ),
  );
  let nextStarted = false;
  const next = queue.acquire("b").then((release) => {
    nextStarted = true;
    return release;
  });
  await Bun.sleep(1);
  expect(nextStarted).toBe(false);
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("Olá");
  expect(nextStarted).toBe(false);
  await reader.cancel();
  (await next)();
  expect(upstreamCancelled).toBe(true);
  queue.close();
});

test("aborting an unconsumed response releases the permit", async () => {
  const queue = make();
  const c = new AbortController();
  let upstreamCancelled = false;
  await admittedResponse(
    queue,
    "a",
    c.signal,
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            upstreamCancelled = true;
          },
        }),
      ),
  );
  const next = queue.acquire("b");
  c.abort();
  (await next)();
  expect(upstreamCancelled).toBe(true);
  queue.close();
});

test("independent groups can run concurrently and closing rejects pending requests", async () => {
  const queue = make(2);
  const a = await queue.acquire("a");
  const b = await queue.acquire("b");
  const next = queue.acquire("a");
  const checked = next.catch((error) => error);
  queue.close();
  expect(await checked).toEqual(new Error("Local inference queue closed."));
  await expect(queue.acquire("a")).rejects.toThrow("closed");
  a();
  b();
});

test("aborted streaming response cannot be accepted as a clean partial result", async () => {
  const queue = make();
  const c = new AbortController();
  const response = await admittedResponse(
    queue,
    "a",
    c.signal,
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("partial"));
          },
        }),
      ),
  );
  const reader = response.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("partial");
  const read = reader.read();
  const rejected = read.catch((error) => error);
  c.abort(new Error("cancelled"));
  expect(await rejected).toEqual(new Error("cancelled"));
  (await queue.acquire("b"))();
  queue.close();
});
