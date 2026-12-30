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

test("decide batches up to 24 questions in one request by default", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => Response.json({ tokens: [1, 2, 3] })),
  });
  const answers = await Effect.runPromise(
    model.decide("Paciente sintético com dispneia.", questions(28)),
  );
  expect(Object.keys(answers)).toHaveLength(28);
  const batches = calls.filter((call) => call.path === "/v1/systemone");
  expect(batches.map((call) => Object.keys(call.body.questions ?? {}).length)).toEqual([24, 4]);
  expect(batches.every((call) => call.body.state === "Paciente sintético com dispneia.")).toBe(
    true,
  );
});

test("decide dynamically splits batches when state plus all questions would exceed context", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    contextTokens: 4096,
    fetch: mockFetch(calls, (content) =>
      Response.json({
        tokens: Array.from({ length: content.startsWith("STATE") ? 3700 : 40 }, () => 1),
      }),
    ),
  });
  // Budget remaining after state (3700) + base reserve (64) = 332 tokens.
  // Each question costs 40 + 32 = 72 tokens -> floor(332 / 72) = 4 questions/batch.
  const answers = await Effect.runPromise(model.decide("STATE longa", questions(10)));
  expect(Object.keys(answers)).toHaveLength(10);
  const batches = calls.filter((call) => call.path === "/v1/systemone");
  expect(batches.map((call) => Object.keys(call.body.questions ?? {}).length)).toEqual([4, 4, 2]);
});

test("decide fails visibly instead of truncating when state plus one question exceeds context", async () => {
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

test("decide fails fast on /tokenize server errors instead of falling back", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => new Response(null, { status: 500 })),
  });
  const error = await Effect.runPromise(
    Effect.flip(model.decide("Paciente sintético.", questions(2))),
  );
  expect(error.message).toContain("modelo local de decisão");
  expect(calls.some((call) => call.path === "/v1/systemone")).toBe(false);
});

test("decide falls back to a conservative estimate when /tokenize is unavailable", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => new Response(null, { status: 404 })),
  });
  // ~9k UTF-8 bytes estimate to more than 4,096 tokens at 2 bytes/token.
  const oversized = "dispneia ".repeat(1000);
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

test("rejects non-finite or out-of-range contextTokens and malformed 200 /tokenize payloads", async () => {
  expect(() =>
    createLlamaSystemOneDecisionModel("http://127.0.0.1:9", { contextTokens: Number.NaN }),
  ).toThrow(RangeError);
  expect(() =>
    createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
      contextTokens: Number.POSITIVE_INFINITY,
    }),
  ).toThrow(RangeError);

  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => Response.json({ unexpected: true })),
  });
  const error = await Effect.runPromise(
    Effect.flip(model.decide("Paciente sintético.", questions(1))),
  );
  expect(error.message).toContain("modelo local de decisão");
  expect(calls.some((call) => call.path === "/v1/systemone")).toBe(false);
});

test("decide caches static question /tokenize counts per instance while always tokenizing state fresh", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, (content) =>
      Response.json({ tokens: Array.from({ length: Math.max(1, content.length) }, () => 1) }),
    ),
  });
  const fixedQuestions = questions(3);
  await Effect.runPromise(model.decide("Estado clínico 1.", fixedQuestions));
  const firstTokenizeCalls = calls.filter((call) => call.path === "/tokenize");
  // 1 state + 3 static prompts on cold pass.
  expect(firstTokenizeCalls).toHaveLength(4);

  await Effect.runPromise(model.decide("Estado clínico 2.", fixedQuestions));
  const secondTokenizeCalls = calls.filter((call) => call.path === "/tokenize").slice(4);
  // Only the new clinical state is tokenized; all 3 static prompts hit the bounded cache.
  expect(secondTokenizeCalls.map((call) => call.body.content)).toEqual(["Estado clínico 2."]);
});

test("revocation after tokenizing the first input forbids every subsequent sidecar payload", async () => {
  const calls: RecordedCall[] = [];
  const model = createLlamaSystemOneDecisionModel("http://127.0.0.1:9", {
    fetch: mockFetch(calls, () => Response.json({ tokens: [1] })),
  });
  const guard = async () => {
    if (calls.length) throw new Error("Revogado");
  };
  await Effect.runPromise(Effect.flip(model.decide("Texto fictício.", questions(2), guard)));
  expect(calls.map((call) => call.path)).toEqual(["/tokenize"]);
});
