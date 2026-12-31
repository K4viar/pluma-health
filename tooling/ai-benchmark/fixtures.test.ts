import { expect, test } from "bun:test";
import { makeModelRegistry, ModelRegistry, type DecisionModel } from "@pluma/ai-pipeline";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Layer } from "effect";
import { cases } from "./clinical-cases";
import { expandedCases } from "./expanded-clinical";
import { ENVIRONMENTS } from "./environments";
import { heldoutCases } from "./heldout-cases";
import { HELDOUT_ENVIRONMENTS } from "./heldout";
import { grade, identifiersCovered, noisy } from "./fixtures";

test("development and held-out cases have unique IDs across the same capabilities", () => {
  const casesByCohort = [...cases, ...expandedCases, ...heldoutCases];
  const environments = [...ENVIRONMENTS, ...HELDOUT_ENVIRONMENTS];
  expect(new Set(casesByCohort.map(({ id }) => id)).size).toBe(casesByCohort.length);
  expect(new Set(environments.map(({ id }) => id)).size).toBe(environments.length);
  expect(HELDOUT_ENVIRONMENTS.every(({ id }) => id.startsWith("ho-"))).toBe(true);
  expect(new Set(HELDOUT_ENVIRONMENTS.map(({ group }) => group))).toEqual(
    new Set(ENVIRONMENTS.map(({ group }) => group)),
  );
});

test("authored cases have usable field references, grading patterns and clean transcripts", () => {
  for (const clinicalCase of [...cases, ...expandedCases, ...heldoutCases]) {
    const { id, assistant, fields } = clinicalCase;
    expect(clinicalCase.turns.length, id).toBeGreaterThan(0);
    expect(assistant, id).toBeGreaterThanOrEqual(0);
    expect(assistant, id).toBeLessThan(fields.length);
    expect(noisy(clinicalCase, true).wer, id).toBe(0);
    for (const field of fields) expect(() => grade(field, ""), id).not.toThrow();
  }
  expect(noisy(cases[0]!)).toEqual(noisy(cases[0]!));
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

test("benchmark grades mocked safety-sensitive proposals and redaction", async () => {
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
      if (serialized.includes("CURB-65") || serialized.includes("NEWS2")) {
        return reply(JSON.stringify({ fields: [] }));
      }
      throw new Error("Unexpected benchmark prompt");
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
    "document-rewrite",
    "score-extract-multi-sequential",
    "rx-eligible",
    "lab-5-alias",
    "lab-5-multi-page",
    "lab-6-alias",
    "lab-6-multi-page",
    "ho-lab-units",
    "pii-registered",
  ];
  for (const id of sampleIds) {
    const env = byId.get(id);
    if (!env) throw new Error(`Missing benchmark environment ${id}`);
    const { checks } = await env.run(ctx);
    expect(checks.length, id).toBeGreaterThan(0);
    expect(
      checks.filter(({ pass }) => !pass),
      id,
    ).toEqual([]);
  }
});
