import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Layer } from "effect";
import { extractReportLabs, refineLabLabels } from "../src/lab-extraction";
import { makeModelRegistry, ModelRegistry } from "../src/model-registry";

const page = (text: string, number: number) => ({ page: number, text, blocks: text.split("\n") });

function extract(first: string, ...pages: string[]) {
  return extractReportLabs(
    { pages: [page(first, 1), ...pages.map((text, index) => page(text, index + 2))] },
    "synthetic-report",
  );
}

test("Portuguese report values retain raw evidence, explicit units and collection date", () => {
  const header = "Data da coleta: 14/02/2024";
  const raw = "  Creatinina sérica: 1,28 mg/dl Referência: 0,60 a 1,20  ";
  const rows = extract(
    header + "\n" + raw,
    "Ureia 38 mg/dL\nHemoglobina 13,4 g/dL\nPlaquetas 150.200 /mm3\nLeucócitos 5 200 /µL\nSódio 139 mmol/L\nPotássio 4,4 mEq/L\nHemoglobina glicada (HbA1c) 5,8%\nGlicose em jejum 90 mg/dL\nTSH 3,2 µUI/mL\nTGO (AST) 19 U/L\nTGP 22 UI/L\nBilirrubina total 1,2 mg/dL\nBilirrubina direta 0,3 mg/dL\nBilirrubina indireta 0,9 mg/dL\nProteína C-reativa 1,5 mg/L\nINR 1,0 sem unidade",
  );
  expect(rows.map(({ analyte, value, unit }) => [analyte, value, unit])).toEqual([
    ["creatinine", 1.28, "mg/dL"],
    ["urea", 38, "mg/dL"],
    ["hemoglobin", 13.4, "g/dL"],
    ["platelets", 150200, "células/mm³"],
    ["leukocytes", 5200, "células/µL"],
    ["sodium", 139, "mmol/L"],
    ["potassium", 4.4, "mEq/L"],
    ["hba1c", 5.8, "%"],
    ["glucose", 90, "mg/dL"],
    ["tsh", 3.2, "µIU/mL"],
    ["ast", 19, "U/L"],
    ["alt", 22, "U/L"],
    ["bilirubin_total", 1.2, "mg/dL"],
    ["bilirubin_direct", 0.3, "mg/dL"],
    ["bilirubin_indirect", 0.9, "mg/dL"],
    ["crp", 1.5, "mg/L"],
    ["inr", 1, "sem unidade"],
  ]);
  expect(rows[0]).toMatchObject({
    rawLabel: "Creatinina sérica",
    referenceRange: "0,60 a 1,20",
    collectionDate: "2024-02-14",
    evidence: { page: 1, excerpt: raw },
    collectionEvidence: { page: 1, excerpt: header },
  });
  expect(rows.at(-1)?.evidence.page).toBe(2);
});

test("missing fields and ambiguous values stay unresolved without inferring report metadata", () => {
  const rows = extract(
    "Emissão: 12/12/2024\nColeta: 31/02/2024\nUreia: 38 mg/dLX\nPCR: Não reagente\nAlbumina: 4,1 g/dL\nCreatinina: <0,5 mg/dL\nCreatinina: 0,6-1,2 mg/dL\nTSH: Referência: 2,4\nBilirrubina total: 1.234 mg/dL",
  );
  expect(
    rows.map(({ analyte, value, unit, collectionDate, collectionEvidence }) => [
      analyte,
      value,
      unit,
      collectionDate,
      collectionEvidence,
    ]),
  ).toEqual([
    ["urea", 38, null, null, null],
    ["crp", { kind: "qualitative", text: "Não reagente" }, null, null, null],
  ]);
  expect(extract("Coleta: 01/01/2024\nINR: 0,9", "Coleta: 02/01/2024")[0]).toMatchObject({
    unit: null,
    collectionDate: null,
  });
  for (const report of [
    "Coleta: 01/01/2024; Coleta: 02/01/2024\nINR: 0,9",
    "Coleta: 01/01/2024\nColeta: 31/02/2024\nINR: 0,9",
  ])
    expect(extract(report)[0]).toMatchObject({ collectionDate: null, collectionEvidence: null });
});

test("scientific-notation leukocyte units and nonstandard thousands-dot hematology aliases extract accurately", async () => {
  const scientific = extract(
    "Data de coleta: 13/03/2026\nLeucócitos: 6,2 10³/µL\nRNI: 1,4 sem unidade",
  );
  expect(scientific.map(({ analyte, value, unit }) => [analyte, value, unit])).toEqual([
    ["leukocytes", 6.2, "10³/µL"],
    ["inr", 1.4, "sem unidade"],
  ]);

  const report = {
    pages: [
      page("Data da coleta: 15/01/2026\nPLT: 182.000 /mm³\nWBC: 8.400 /mm³\nCREA: 1.234 mg/dL", 1),
    ] as const,
  };
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const text = JSON.stringify(prompt);
      expect(text).toContain("PLT");
      expect(text).toContain("WBC");
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              choices: [
                { index: 0, analyte: "platelets" },
                { index: 1, analyte: "leukocytes" },
                { index: 2, analyte: "creatinine" },
              ],
            }),
          },
        ],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 10, text: 10, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { scribe: model } }),
  );
  const aliases = await Effect.runPromise(
    refineLabLabels(report, {}).pipe(Effect.provide(registry)),
  );
  expect(model.doGenerateCalls).toHaveLength(1);
  const rows = extractReportLabs(report, "synthetic-report", aliases);
  expect(rows.map(({ analyte, value, unit }) => [analyte, value, unit])).toEqual([
    ["platelets", 182000, "células/mm³"],
    ["leukocytes", 8400, "células/mm³"],
  ]);
});
