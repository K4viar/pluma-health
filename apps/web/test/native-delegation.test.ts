import { expect, test } from "bun:test";
import { runNativeDelegation } from "../src/lib/native-delegation";

test("finishing device delegation does not abort the successful response body", async () => {
  const url = new URL(
    "https://example.invalid/api/encounters/" + crypto.randomUUID() + "/scores/propose",
  );
  let requestSignal: AbortSignal | null | undefined;
  let pollSignal: AbortSignal | null | undefined;
  const send = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (String(input).includes("/device-delegation/")) {
      pollSignal = init?.signal;
      return new Promise<Response>((resolve) => {
        if (pollSignal?.aborted) resolve(Response.json(null));
        else pollSignal?.addEventListener("abort", () => resolve(Response.json(null)), { once: true });
      });
    }
    requestSignal = init?.signal;
    return Promise.resolve(
      new Response("[]", { headers: { "X-Pluma-Device-Delegation": "attached" } }),
    );
  };
  const response = await runNativeDelegation(
    url,
    { method: "POST" },
    async () => {
      throw new Error("No native task expected");
    },
    send,
  );
  expect(pollSignal?.aborted).toBe(true);
  expect(requestSignal?.aborted).toBe(false);
  expect(await response.json()).toEqual([]);
});
