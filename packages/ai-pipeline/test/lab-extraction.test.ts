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
  ).rows;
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
    "Emissão: 12/12/2024\nColeta: 31/02/2024\nUreia: 38 mg/dLX\nProteína C reativa: Não reagente\nAlbumina: 4,1 g/dL\nCreatinina: <0,5 mg/dL\nCreatinina: 0,6-1,2 mg/dL\nTSH: Referência: 2,4\nBilirrubina total: 1.234 mg/dL",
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
    ["creatinine", { kind: "censored", operator: "<", threshold: 0.5 }, "mg/dL", null, null],
  ]);
  expect(extract("Coleta: 01/01/2024\nINR: 0,9", "Coleta: 02/01/2024")[0]).toMatchObject({
    unit: null,
    collectionDate: "2024-01-01",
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
  const { rows } = extractReportLabs(report, "synthetic-report", aliases);
  expect(rows.map(({ analyte, value, unit }) => [analyte, value, unit])).toEqual([
    ["platelets", 182000, "células/mm³"],
    ["leukocytes", 8400, "células/mm³"],
  ]);
});

test("a result is not the first number in a range, past section or collapsed table", () => {
  const { rows, reviewSummary } = extractReportLabs(
    {
      pages: [
        page(
          [
            "Data da coleta: 10/12/2025",
            "Creatinina 0,7 mg/dL - 1,2 mg/dL",
            "Creatinina: 1,2 mg/dL Referência: 0,6 a 1,1",
            "Resultados anteriores (11/2024)",
            "Data da coleta: 11/11/2024",
            "Creatinina: 2,4 mg/dL",
          ].join("\n"),
          1,
        ),
        page(
          [
            "Ureia: 55 mg/dL",
            "Resultados atuais",
            "Coleta: 11/12/2025",
            "Analito | Resultado anterior | Resultado atual | Referência",
            "Creatinina | 2,4 mg/dL | 1,0 mg/dL | 0,6 a 1,1",
            "Creatinina 2,4 mg/dL 1,0 mg/dL",
          ].join("\n"),
          2,
        ),
      ],
    },
    "report",
  );
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    value: 1.2,
    line: 3,
    collectionDate: "2025-12-10",
    referenceRange: "0,6 a 1,1",
  });
  expect(rows[1]).toMatchObject({
    value: 1,
    line: 5,
    collectionDate: "2025-12-11",
    priorResultText: "2,4 mg/dL",
    evidence: { page: 2, excerpt: "Creatinina | 2,4 mg/dL | 1,0 mg/dL | 0,6 a 1,1" },
  });
  expect(reviewSummary.counts).toMatchObject({ prior_or_reference: 3, ambiguous_result: 2 });
  const collapsed = extract("Analito Resultado anterior Resultado atual\nCreatinina: 2,4 mg/dL");
  expect(collapsed).toEqual([]);
});

test("non-point values, zero, unreadable pages and exact counts survive review limits", () => {
  const { rows, reviewSummary } = extractReportLabs(
    {
      pages: [
        page(
          [
            "Coleta: 02/01/2026",
            "PCR: <0,5 mg/L",
            "INR: 0",
            "TFGe: >=90 mL/min/1,73m²",
            ...Array(79).fill("Ureia: 38 mg/dL"),
            "X".repeat(1001),
          ].join("\n"),
          1,
        ),
        page("", 2),
      ],
    },
    "r",
  );
  expect(rows.slice(0, 3).map((r) => r.value)).toEqual([
    { kind: "censored", operator: "<", threshold: 0.5 },
    0,
    { kind: "censored", operator: "≥", threshold: 90 },
  ]);
  expect(reviewSummary).toMatchObject({
    currentCandidates: 80,
    counts: { candidate_limit: 2, long_line: 1, blank_page: 1 },
  });
  const capped = extractReportLabs(
    { pages: [page(Array(170).fill("Ureia: 38 mg/dL").join("\n"), 1)] },
    "r",
  ).reviewSummary;
  expect(capped.notices).toHaveLength(80);
  expect(capped.unlistedNotices).toBe(90);
  expect(capped.counts.candidate_limit).toBe(90);
});
test("a generic results label cannot reclassify a historical section, nor inherit an unreadable date", () => {
  const rows = extract(
    "Coleta: 12/12/2024\nHistórico\nResultados\nAnalito | Resultado\nCreatinina | 1 mg/dL",
    "Resultados atuais\nColeta: ilegível\nPCR: ≤0,5 mg/L",
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    analyte: "crp",
    value: { kind: "censored", operator: "≤", threshold: 0.5 },
    collectionDate: null,
  });
  expect(extract("Creatinina: 2 Mg/dL")[0]?.unit).toBeNull();
});

test("explicit unit and prior columns preserve empty positions and current value", () => {
  const rows = extract(
    "Analito\tResultado anterior\tResultado atual\tUnidade\tReferência\nCreatinina\t\t0,9\tmg/dL\t0,6 a 1,1",
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    value: 0.9,
    unit: "mg/dL",
    priorResultText: null,
    referenceRange: "0,6 a 1,1",
    line: 2,
  });
});

test("collection evidence cannot point back from a later header or cross a historical section", () => {
  const rows = extract(
    "PCR: 4 mg/L\nColeta: 02/03/2024\nUreia: 40 mg/dL\nHistórico\nPCR: 10 mg/L",
    "Resultados atuais\nPCR: 6 mg/L",
  );
  expect(rows.map((r) => [r.analyte, r.collectionDate])).toEqual([
    ["crp", null],
    ["urea", "2024-03-02"],
    ["crp", null],
  ]);
});

test("qualified reference headings stay out of the current block; ambiguous scaled counts are not magnified", () => {
  for (const heading of [
    "Valores de referência: adultos",
    "Referência (adultos)",
    "Intervalos de referência: jejum",
    "VR: adultos",
    "Ref. (crianças)",
  ]) {
    const text =
      "Coleta: 05/01/2025\n" +
      heading +
      "\nCreatinina: 1,1 mg/dL\nResultados atuais\nColeta: 06/01/2025\nUreia: 40 mg/dL";
    const { rows, reviewSummary } = extractReportLabs(
      { pages: [page(text, 1)] },
      "synthetic-report",
    );
    expect(rows.map((r) => [r.analyte, r.value, r.collectionDate])).toEqual([
      ["urea", 40, "2025-01-06"],
    ]);
    expect(reviewSummary.counts.prior_or_reference).toBe(1);
  }
  const text = [
    "Coleta: 05/01/2025",
    "Leucócitos: 6.200 10³/µL",
    "Plaquetas: <150.000 x10³/mm³",
    "Leucócitos: 6.200",
    "Plaquetas: 150.000 /mm3",
    "Leucócitos: 6.200 /µL",
    "Leucócitos: 6,2 10³/µL",
  ].join("\n");
  const { rows, reviewSummary } = extractReportLabs({ pages: [page(text, 1)] }, "synthetic-report");
  expect(rows.map((r) => [r.analyte, r.value, r.unit])).toEqual([
    ["platelets", 150000, "células/mm³"],
    ["leukocytes", 6200, "células/µL"],
    ["leukocytes", 6.2, "10³/µL"],
  ]);
  expect(reviewSummary.counts.ambiguous_result).toBe(3);
});

test("bare PCR without a CRP concentration unit is not mapped to C-reactive protein", () => {
  const text = [
    "Coleta: 05/01/2025",
    "Biologia molecular: pesquisa sintética",
    "PCR: Detectado",
    "PCR: 28",
    "PCR: 12 mg/L",
    "Proteína C reativa: Não reagente",
  ].join("\n");
  const { rows, reviewSummary } = extractReportLabs({ pages: [page(text, 1)] }, "synthetic-report");
  expect(rows.map((r) => [r.analyte, r.value])).toEqual([
    ["crp", 12],
    ["crp", { kind: "qualitative", text: "Não reagente" }],
  ]);
  expect(reviewSummary.counts.ambiguous_result).toBe(2);
});

test("resets table columns across pages and avoids ReDoS on space-padded OCR lines", () => {
  const started = performance.now();
  const padded = `Creatinina:${" ".repeat(900)}1,1`;
  const { rows } = extractReportLabs(
    {
      pages: [
        page(
          "Coleta: 05/01/2025\nExame | Resultado | Anterior\nUreia | 40 mg/dL | 35 mg/dL\n" +
            padded,
          1,
        ),
        page("Coleta: 05/01/2025\nPotássio: 4,2 mEq/L", 2),
      ],
    },
    "synthetic-multipage",
  );
  expect(performance.now() - started).toBeLessThan(200);
  expect(rows.map((r) => [r.analyte, r.value])).toEqual([
    ["urea", 40],
    ["potassium", 4.2],
  ]);
});
