import { expect, test } from "bun:test";
import { Effect } from "effect";
import { createLlamaSystemOneDecisionModel, type SystemOneQuestion } from "../src/decision-model";

function questions(count: number): Record<string, SystemOneQuestion> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `q${index}`,
      { type: "noul", instructions: `Pergunta sintética ${index}?` } satisfies SystemOneQuestion,
    ]),
  );
}

interface RecordedCall {
  readonly path: string;
  readonly body: { state?: string; questions?: Record<string, unknown>; content?: string };
}

function mockFetch(calls: RecordedCall[], tokenize: (content: string) => Response): typeof fetch {
  const handler = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Test double parses its own recorded request body.
    const body = JSON.parse(
      typeof init?.body === "string" ? init.body : "{}",
    ) as RecordedCall["body"];
    calls.push({ path: url.pathname, body });
    if (url.pathname === "/tokenize") return tokenize(body.content ?? "");
    const answers = Object.fromEntries(
      Object.keys(body.questions ?? {}).map((key) => [key, { type: "noul", noul: 0.9 }]),
    );
    return Response.json({ answers });
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Test double for the loopback llama-server.
  return handler as typeof fetch;
}

test("decide batches 16 questions per request by default", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => Response.json({ tokens: [1, 2, 3] })),
  });
  const answers = await Effect.runPromise(
    model.decide("Paciente sintético com dispneia.", questions(20)),
  );
  expect(Object.keys(answers)).toHaveLength(20);
  const batches = calls.filter((call) => call.path === "/v1/systemone");
  expect(batches.map((call) => Object.keys(call.body.questions ?? {}).length)).toEqual([16, 4]);
  expect(batches.every((call) => call.body.state === "Paciente sintético com dispneia.")).toBe(
    true,
  );
});

test("decide fails visibly instead of truncating when the exact token count exceeds the context", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => Response.json({ tokens: Array.from({ length: 5000 }, () => 1) })),
  });
  const error = await Effect.runPromise(
    Effect.flip(model.decide("Transcrição sintética longa.", questions(2))),
  );
  expect(error.message).toContain("4.096 tokens");
  expect(error.message).toContain("sem truncar");
  expect(calls.some((call) => call.path === "/v1/systemone")).toBe(false);
});

test("decide falls back to a conservative estimate when /tokenize is unavailable", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => new Response(null, { status: 404 })),
  });
  // ~15k UTF-8 bytes estimate to more than 4,096 tokens at 3 bytes/token.
  const oversized = "dispneia ".repeat(1700);
  const error = await Effect.runPromise(Effect.flip(model.decide(oversized, questions(1))));
  expect(error.message).toContain("sem truncar");
  expect(calls.some((call) => call.path === "/v1/systemone")).toBe(false);

  const answers = await Effect.runPromise(
    model.decide("Paciente sintético estável.", questions(1)),
  );
  expect(answers.q0).toEqual({ type: "noul", noul: 0.9 });
});

test("decide with no questions never calls the server", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => Response.json({ tokens: [] })),
  });
  expect(await Effect.runPromise(model.decide("Estado sintético.", {}))).toEqual({});
  expect(calls).toHaveLength(0);
});
