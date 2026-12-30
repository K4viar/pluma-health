import { describe, expect, test } from "bun:test";
import { makeModelRegistry, ModelRegistry, type DecisionModel } from "@pluma/ai-pipeline";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Layer } from "effect";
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
    expect(ENVIRONMENTS.length).toBe(740);
    expect(HELDOUT_ENVIRONMENTS.length).toBe(148);
    expect(new Set([...ENVIRONMENTS, ...HELDOUT_ENVIRONMENTS].map((e) => e.id)).size).toBe(888);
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

test("mock dry-run exercises all 10 capability groups including document-rewrite and hematology labs", async () => {
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 10, text: 10, reasoning: undefined },
  };
  const finishReason = { unified: "stop" as const, raw: "stop" };
  const reply = (text: string) => ({
    content: [{ type: "text" as const, text }],
    finishReason,
    usage,
    warnings: [],
  });

  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const serialized = JSON.stringify(prompt);
      if (serialized.includes("Classifique rótulos laboratoriais")) {
        const choices: { index: number; analyte: string }[] = [];
        if (serialized.includes("PLT")) choices.push({ index: 0, analyte: "platelets" });
        if (serialized.includes("WBC")) choices.push({ index: 0, analyte: "leukocytes" });
        if (serialized.includes("RNI")) choices.push({ index: 0, analyte: "inr" });
        return reply(JSON.stringify({ choices }));
      }
      if (serialized.includes("Selecione IDs de grupos")) {
        const match = /([a-z_]+:endocrinologia-e-eletrolitos)/u.exec(serialized);
        return reply(JSON.stringify({ ids: match ? [match[1]] : [] }));
      }
      if (serialized.includes("diabetes-tipo-2-inicial")) {
        return reply(JSON.stringify({ ids: ["diabetes-tipo-2-inicial"] }));
      }
      if (serialized.includes("Reescreva em linguagem clínica objetiva")) {
        return reply(
          JSON.stringify({
            proposedText: "Tosse seca há 3 dias, afebril. Orientado retorno em 7 dias.",
            summary: "Redação clínica objetiva preservando os fatos.",
            sourceNumbers: [1],
          }),
        );
      }
      if (
        serialized.includes('\\"etapa\\":\\"rascunho\\"') &&
        serialized.includes('\\"campos\\":')
      ) {
        const count = serialized.includes("Evolução clínica") ? cases[0]!.fields.length : 1;
        return reply(
          JSON.stringify({
            fields: Array.from({ length: count }, (_, i) => ({
              id: i + 1,
              status: "filled",
              text: "Resumo sintético verificado.",
              sources: [1],
            })),
          }),
        );
      }
      if (serialized.includes('\\"etapa\\":\\"verificacao\\"')) {
        const count = serialized.includes("Evolução clínica") ? cases[0]!.fields.length : 1;
        return reply(
          JSON.stringify({
            fields: Array.from({ length: count }, (_, i) => ({
              id: i + 1,
              status: "filled",
              fulfillment: "complete",
              text: "Resumo sintético verificado.",
              sources: [1],
              reason: "Verificado no teste sintético.",
              conflicts: [],
              uncertainties: [],
            })),
          }),
        );
      }
      if (serialized.includes("CURB-65") || serialized.includes("NEWS2")) {
        return reply(JSON.stringify({ fields: [] }));
      }
      if (serialized.includes("orientação ao paciente")) {
        return reply("Retornar em 7 dias ou procurar atendimento se surgir febre [Fonte 1].");
      }
      return reply(
        JSON.stringify({
          sections: [
            {
              section: "Queixa principal",
              content: "Dor torácica avaliada.",
              citations: [],
            },
          ],
        }),
      );
    },
  });

  const decisionModel: DecisionModel = {
    decide: (_state, questions) =>
      Effect.succeed(
        Object.fromEntries(
          Object.keys(questions).map((key) => [
            key,
            {
              type: "noul" as const,
              noul: key === "respiratory-oxygenation" || key === "curb-65" ? 0.95 : 0.05,
            },
          ]),
        ),
      ),
  };

  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry(
      {},
      {
        nativeCalculatorTools: false,
        decisionModels: { score_router: decisionModel },
        models: { scribe: model, score_extractor: model, rx_selector: model },
      },
    ),
  );
  const ctx = {
    registry,
    model,
    detector: async (texts: readonly string[]) => {
      const joined = texts.join("\n");
      const found: { text: string; category: "name" | "email" }[] = [];
      if (joined.includes("Pessoa Fictícia Azul"))
        found.push({ text: "Pessoa Fictícia Azul", category: "name" });
      if (joined.includes("azul@example.invalid"))
        found.push({ text: "azul@example.invalid", category: "email" });
      return found;
    },
  };

  const byId = new Map([...ENVIRONMENTS, ...HELDOUT_ENVIRONMENTS].map((e) => [e.id, e]));
  const sampleIds = [
    "scribe-01-clean",
    "document-01",
    "free-scribe-01",
    "assistant-guidance",
    "document-rewrite",
    "score-route-pneumonia",
    "score-extract-multi-sequential",
    "rx-eligible",
    "lab-5-alias",
    "lab-5-multi-page",
    "lab-6-alias",
    "lab-6-multi-page",
    "ho-lab-units",
    "pii-registered",
  ];
  const groupsSeen = new Set<string>();
  for (const id of sampleIds) {
    const env = byId.get(id);
    expect(env, id).toBeDefined();
    groupsSeen.add(env!.group);
    const result = await env!.run(ctx);
    expect(result.checks.length, id).toBeGreaterThan(0);
    if (
      id === "document-rewrite" ||
      id === "score-extract-multi-sequential" ||
      id === "rx-eligible" ||
      id === "pii-registered" ||
      id.startsWith("lab-") ||
      id === "ho-lab-units"
    ) {
      expect(
        result.checks.every((item) => item.pass),
        `${id}: ${JSON.stringify(result.checks.filter((item) => !item.pass))}`,
      ).toBe(true);
    }
  }
  expect(groupsSeen.size).toBe(10);
});
