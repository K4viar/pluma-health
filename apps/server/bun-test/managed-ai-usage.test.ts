import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeManagedUsage, managedRequestLimit, readManagedUsage } from "../src/managed-ai-usage";

test("hosted cloud request allowance defaults to zero and persists across restart", () => {
  expect(managedRequestLimit({})).toBe(0);
  expect(() => managedRequestLimit({ PLUMA_MANAGED_AI_REQUESTS_PER_MONTH: "Infinity" })).toThrow();
  const dir = mkdtempSync(join(tmpdir(), "pluma-usage-"));
  const path = join(dir, "meter.sqlite");
  let date = new Date("2026-12-07T00:00:00Z");
  try {
    const first = makeManagedUsage(path, 2, () => date);
    first.reserve("scribe");
    first.reserve("score_router");
    first.observe("scribe", 10, 20);
    expect(() => first.reserve("scribe")).toThrow();
    first.close();
    const second = makeManagedUsage(path, 2, () => date);
    try {
      expect(() => second.reserve("rx_selector")).toThrow();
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
      second.reserve("scribe");
      expect(second.status().roles[0]?.requests).toBe(1);
    } finally {
      second.close();
    }
    const disabled = makeManagedUsage(path, 0, () => date);
    try {
      expect(() => disabled.reserve("scribe")).toThrow();
    } finally {
      disabled.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
