import { expect, test } from "bun:test";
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
