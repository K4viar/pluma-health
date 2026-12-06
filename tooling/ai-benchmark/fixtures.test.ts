import { describe, expect, test } from "bun:test";
import { cases } from "./clinical-cases";
import { expandedCases } from "./expanded-clinical";
import { ENVIRONMENTS } from "./environments";
import { heldoutCases } from "./heldout-cases";
import { HELDOUT_ENVIRONMENTS } from "./heldout";
import { grade, makeTemplate, noisy, identifiersCovered } from "./fixtures";

describe("AI benchmark corpus", () => {
  test("has distinct environment identifiers and expanded capability coverage", () => {
    expect(ENVIRONMENTS.length).toBeGreaterThanOrEqual(530);
    expect(new Set(ENVIRONMENTS.map((e) => e.id)).size).toBe(ENVIRONMENTS.length);
    expect(new Set(ENVIRONMENTS.map((e) => e.group)).size).toBe(10);
    const all = [...cases, ...expandedCases];
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
  });

  test("held-out cohort is disjoint, complete across capabilities and separately addressable", () => {
    expect(ENVIRONMENTS.length).toBe(735);
    expect(HELDOUT_ENVIRONMENTS.length).toBe(148);
    expect(new Set([...ENVIRONMENTS, ...HELDOUT_ENVIRONMENTS].map((e) => e.id)).size).toBe(883);
    expect(HELDOUT_ENVIRONMENTS.every((e) => e.id.startsWith("ho-"))).toBe(true);
    expect(new Set(HELDOUT_ENVIRONMENTS.map((e) => e.group)).size).toBe(10);
    expect(new Set([...cases, ...expandedCases, ...heldoutCases].map((c) => c.id)).size).toBe(78);
  });
  for (const c of [...cases, ...expandedCases, ...heldoutCases]) {
    test(`case ${c.id}: valid template, grading patterns and reproducible transcript`, () => {
      expect(c.fields.length).toBeGreaterThan(0);
      expect(c.turns.length).toBeGreaterThan(0);
      expect(c.assistant).toBeGreaterThanOrEqual(0);
      expect(c.assistant).toBeLessThan(c.fields.length);
      expect(noisy(c, true).wer).toBe(0);
      expect(noisy(c)).toEqual(noisy(c));
      expect(Number.isFinite(noisy(c).wer)).toBe(true);
      const { fields } = makeTemplate(c);
      expect(fields.length).toBe(c.fields.length);
      expect(new Set(fields.map((f) => f.id)).size).toBe(fields.length);
      for (const f of c.fields) expect(() => grade(f, "")).not.toThrow();
    });
  }
});

test("partial removal of one identifier fragment is not full redaction", () => {
  const text = "Paciente Pessoa Inventada\nAzul e Pessoa Inventada\nAzul.";
  expect(identifiersCovered(text, ["Pessoa Inventada\nAzul"], [{ originalValue: "Azul" }])).toBe(
    false,
  );
  expect(
    identifiersCovered(
      text,
      ["Pessoa Inventada\nAzul"],
      [{ originalValue: "Pessoa Inventada" }, { originalValue: "Azul" }],
    ),
  ).toBe(true);
});
