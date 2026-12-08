import { expect, spyOn, test } from "bun:test";
import { makeModelRegistry } from "@medsuite/ai-pipeline";
import type { CloudZdrProvider } from "@medsuite/contracts/ai/provider-config";
import { generateText, jsonSchema, Output, streamText } from "ai";
import { Effect, Schema } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  makeManagedUsage,
  managedRequestLimit,
  managedTokenLimit,
  readManagedUsage,
} from "../src/managed-ai-usage";

const model = "synthetic-model";
const payload = JSON.stringify({
  model,
  messages: [{ role: "user", content: "Synthetic test" }],
});
const reserve = (
  usage: ReturnType<typeof makeManagedUsage>,
  role: "scribe" | "score_router" | "rx_selector",
) => usage.reserve(role, payload, model);

test("hosted cloud request allowance defaults to zero and persists across restart", () => {
  expect(managedRequestLimit({})).toBe(0);
  expect(managedTokenLimit({})).toBe(0);
  expect(() => managedRequestLimit({ PLUMA_MANAGED_AI_REQUESTS_PER_MONTH: "Infinity" })).toThrow();
  const dir = mkdtempSync(join(tmpdir(), "pluma-usage-"));
  const path = join(dir, "meter.sqlite");
  let date = new Date("2026-12-07T00:00:00Z");
  try {
    const first = makeManagedUsage(path, 10, 163840, () => date);
    reserve(first, "scribe");
    reserve(first, "score_router");
    first.observe("scribe", 10, 20);
    expect(() => reserve(first, "scribe")).toThrow();
    first.close();
    const second = makeManagedUsage(path, 10, 163840, () => date);
    try {
      expect(() => reserve(second, "rx_selector")).toThrow();
      expect(readManagedUsage(path, date).roles).toEqual([
        {
          month: "2026-12",
          role: "score_router",
          requests: 1,
          observations: 0,
          inputTokens: 0,
          outputTokens: 0,
        },
        {
          month: "2026-12",
          role: "scribe",
          requests: 1,
          observations: 1,
          inputTokens: 10,
          outputTokens: 20,
        },
      ]);
      date = new Date("2027-01-01T00:00:00Z");
      reserve(second, "scribe");
      expect(second.status().roles[0]?.requests).toBe(1);
    } finally {
      second.close();
    }
    const disabled = makeManagedUsage(path, 10, 0, () => date);
    try {
      expect(() => reserve(disabled, "scribe")).toThrow();
    } finally {
      disabled.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("managed requests are bounded before transport and invalid requests do not spend quota", () => {
  const usage = makeManagedUsage(":memory:", 10, 81920);
  try {
    const body = JSON.parse(payload);
    for (const extra of [
      { n: 2 },
      { max_tokens: 8193 },
      { max_completion_tokens: -1 },
      { max_tokens: 10, max_completion_tokens: 10 },
      { messages: [{ role: "user", content: [{ type: "image_url" }] }] },
      { messages: [{ role: "user", content: "x".repeat(65536) }] },
      { reasoning_effort: "high" },
      { tools: [{ type: "function", function: { name: "calcular" } }] },
      { tool_choice: "auto" },
    ]) {
      expect(() => usage.reserve("scribe", JSON.stringify({ ...body, ...extra }), model)).toThrow();
    }
    expect(() => usage.reserve("scribe", payload, "wrong-model")).toThrow();
    expect(usage.status().reservedTokenUnits).toBe(0);
    expect(JSON.parse(reserve(usage, "scribe")).max_tokens).toBe(8192);
    expect(usage.status().reservedTokenUnits).toBe(81920);
    expect(() => reserve(usage, "scribe")).toThrow();
  } finally {
    usage.close();
  }
});

const routing = (body: Record<string, unknown>) => ({
  ...body,
  provider: {
    only: ["approved-endpoint"],
    zdr: true,
    allow_fallbacks: false,
    data_collection: "deny",
  },
  session_id: "a".repeat(64),
});

test("trusted routing metadata is added after validation and counted in the final byte limit", () => {
  const usage = makeManagedUsage(":memory:", 10, 81920);
  try {
    expect(() =>
      usage.reserve(
        "scribe",
        JSON.stringify({ ...JSON.parse(payload), provider: { zdr: false } }),
        model,
        routing,
      ),
    ).toThrow();
    expect(() =>
      usage.reserve("scribe", payload, model, (body) => ({
        ...body,
        session_id: "a".repeat(65536),
      })),
    ).toThrow();
    expect(usage.status().reservedTokenUnits).toBe(0);
    const result = JSON.parse(usage.reserve("scribe", payload, model, routing));
    expect(result.provider).toEqual({
      only: ["approved-endpoint"],
      zdr: true,
      allow_fallbacks: false,
      data_collection: "deny",
    });
    expect(result.session_id).toBe("a".repeat(64));
    expect(result.max_tokens).toBe(8192);
    expect(usage.status().reservedTokenUnits).toBe(81920);
  } finally {
    usage.close();
  }
});

test("real SDK cloud requests enforce the selected privacy policy and strict wire boundary, with or without hosted quotas", async () => {
  const provider: CloudZdrProvider = {
    kind: "cloud_zdr",
    providerId: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "synthetic/model",
    apiKeyRef: "TEST",
    zdrAllowlistId: "test",
    requireDeidentification: true,
  };
  const allowlist = [
    {
      id: "test",
      providerId: provider.providerId,
      baseUrl: provider.baseUrl,
      models: [provider.model],
      directTextCredentialRef: "TEST",
      openRouter: {
        strictZdrVerified: true as const,
        approvedCredentialRef: "TEST",
        providers: ["synthetic/endpoint"],
      },
    },
  ];
  const session = "b".repeat(64);
  const captured: Record<string, unknown>[] = [];
  let redact = true;
  let detectorCalls = 0;
  const syntheticUsage = { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 };
  const originalFetch = globalThis.fetch;
  using transport = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== "https://openrouter.ai") return originalFetch(input, init);
        expect(url.href).toBe("https://openrouter.ai/api/v1/chat/completions");
        expect(init?.method).toBe("POST");
        expect(init?.redirect).toBe("error");
        if (typeof init?.body !== "string") throw new Error("Expected JSON request body");
        const wire = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(
          JSON.parse(init.body),
        );
        captured.push(wire);
        const sent = JSON.stringify(wire.messages);
        expect(sent).toContain(redact ? "[PII_NAME_1]" : "Ana Pessoa");
        expect(sent).not.toContain(redact ? "Ana Pessoa" : "[PII_NAME_1]");
        const syntheticText = redact ? "Resumo para [PII_NAME_1]." : "Resumo para Ana Pessoa.";
        expect(wire.provider).toEqual({
          only: ["synthetic/endpoint"],
          allow_fallbacks: false,
          zdr: true,
          data_collection: "deny",
          require_parameters: true,
        });
        expect(wire.model).toBe(provider.model);
        expect(wire.session_id).toBe(session);
        expect(wire).not.toHaveProperty("tools");
        expect(wire).not.toHaveProperty("plugins");
        if (wire.stream) {
          const chunks = [
            {
              id: "test",
              model: provider.model,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    content: redact ? "Resumo para [PII_" : "Resumo para Ana ",
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              id: "test",
              model: provider.model,
              choices: [
                {
                  index: 0,
                  delta: { content: redact ? "NAME_1]." : "Pessoa." },
                  finish_reason: "stop",
                },
              ],
              usage: syntheticUsage,
            },
          ];
          return new Response(
            chunks.map((chunk) => "data: " + JSON.stringify(chunk) + "\n\n").join("") +
              "data: [DONE]\n\n",
            {
              headers: { "Content-Type": "text/event-stream" },
            },
          );
        }
        return Response.json({
          id: "test",
          model: provider.model,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({ text: syntheticText }),
              },
              finish_reason: "stop",
            },
          ],
          usage: syntheticUsage,
        });
      },
      { preconnect() {} },
    ),
  );
  const usage = makeManagedUsage(":memory:", 4, 81920 * 4);
  try {
    for (const requireDeidentification of [true, false]) {
      redact = requireDeidentification;
      for (const hosted of [false, true]) {
        const registry = makeModelRegistry(
          {
            scribe: { ...provider, requireDeidentification },
            ...(redact && { deidentifier: { kind: "openmed_pii" } as const }),
          },
          {
            allowlist,
            resolveApiKey: () => "synthetic-test-key",
            cacheSessionId: () => session,
            openMedPiiDetector: async (texts) => {
              detectorCalls++;
              if (!redact) throw new Error("Unexpected detector invocation on direct route");
              return texts.some((text) => text.includes("Ana Pessoa"))
                ? [{ text: "Ana Pessoa", category: "name" as const }]
                : [];
            },
            ...(hosted && { authorizeCloudRequest: usage.reserve }),
          },
        );
        const languageModel = await Effect.runPromise(
          registry.get("scribe", { patientNames: ["Ana Pessoa"] }),
        );
        const result = await generateText({
          model: languageModel,
          prompt: "Ana Pessoa com tosse.",
          maxRetries: 0,
          output: Output.object({
            schema: jsonSchema<{ text: string }>({
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
              additionalProperties: false,
            }),
          }),
        });
        expect(result.output.text).toBe("Resumo para Ana Pessoa.");
        const streamed = streamText({
          model: languageModel,
          prompt: "Ana Pessoa com tosse.",
          maxRetries: 0,
        });
        expect(await streamed.text).toBe("Resumo para Ana Pessoa.");
      }
    }
    expect(detectorCalls).toBe(4);
    expect(transport).toHaveBeenCalledTimes(8);
    expect(captured).toHaveLength(8);
    expect(usage.status().reservedTokenUnits).toBe(81920 * 4);
    expect(captured.filter((body) => body.stream === true)).toHaveLength(4);
    expect(captured.filter((body) => body.response_format !== undefined)).toHaveLength(4);
  } finally {
    usage.close();
  }
});

test("generic approved ZDR route sends direct text unchanged to its exact chat endpoint", async () => {
  const provider: CloudZdrProvider = {
    kind: "cloud_zdr",
    providerId: "synthetic",
    baseUrl: "https://zdr.example.invalid/v1/",
    model: "synthetic",
    apiKeyRef: "TEST",
    zdrAllowlistId: "test",
    requireDeidentification: false,
  };
  const prompt = "Pessoa Sintética: texto literal [PII_NAME_1].";
  using transport = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        expect(new URL(input instanceof Request ? input.url : input).href).toBe(
          "https://zdr.example.invalid/v1/chat/completions",
        );
        expect(init?.method).toBe("POST");
        expect(init?.redirect).toBe("error");
        if (typeof init?.body !== "string") throw new Error("Expected text body");
        expect(JSON.parse(init.body)).toMatchObject({
          model: provider.model,
          messages: [{ role: "user", content: prompt }],
        });
        return Response.json({
          id: "synthetic",
          model: provider.model,
          choices: [
            { index: 0, message: { role: "assistant", content: prompt }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        });
      },
      { preconnect() {} },
    ),
  );
  const registry = makeModelRegistry(
    { scribe: provider },
    {
      allowlist: [
        {
          id: "test",
          providerId: provider.providerId,
          baseUrl: provider.baseUrl,
          models: [provider.model],
          directTextCredentialRef: "TEST",
        },
      ],
      resolveApiKey: () => "synthetic-key",
    },
  );
  const result = await generateText({
    model: await Effect.runPromise(registry.get("scribe")),
    prompt,
    maxRetries: 0,
  });
  expect(result.text).toBe(prompt);
  expect(transport).toHaveBeenCalledTimes(1);
});
