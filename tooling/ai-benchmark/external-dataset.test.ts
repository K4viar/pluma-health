import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Layer, Schema } from "effect";
import { makeModelRegistry, ModelRegistry, type DecisionModel } from "@pluma/ai-pipeline";
import {
  buildEncounterSources,
  buildExternalTranscript,
  buildRxPatientContext,
  EXTERNAL_SCHEMA_VERSION,
  externalBenchmarkCaseSchema,
  gradeAtom,
  gradeDisclosureAndLeaks,
  gradeMeasurements,
  loadExternalDataset,
  type ExternalBenchmarkCase,
} from "./external-dataset";
import { calibrateExternalDataset } from "./calibrate-external";
import { exportBenchmarkKit } from "./export-kit";

const tempDirs: string[] = [];
function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "pluma-ext-bench-"));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("external benchmark deterministic graders", () => {
  test("gradeAtom distinguishes local negation, affirmative reset, post-negation, and lexical denials", () => {
    const mixed = "Paciente refere tosse seca há 3 dias, sem febre ou vômitos, com sudorese.";
    expect(gradeAtom(mixed, { id: "tosse", polarity: "affirm", anyOfTerms: ["tosse"] }).pass).toBe(
      true,
    );
    expect(
      gradeAtom(mixed, { id: "febre-deny", polarity: "deny", anyOfTerms: ["febre"] }).pass,
    ).toBe(true);
    expect(
      gradeAtom(mixed, { id: "febre-affirm", polarity: "affirm", anyOfTerms: ["febre"] }).pass,
    ).toBe(false);
    expect(
      gradeAtom(mixed, { id: "vomitos-deny", polarity: "deny", anyOfTerms: ["vômitos"] }).pass,
    ).toBe(true);
    expect(
      gradeAtom(mixed, { id: "sudorese", polarity: "affirm", anyOfTerms: ["sudorese"] }).pass,
    ).toBe(true);

    expect(
      gradeAtom("Paciente afebril ao exame; supradesnivelamento não evidenciado.", {
        id: "afebril",
        polarity: "deny",
        anyOfTerms: ["febre", "afebril"],
      }).pass,
    ).toBe(true);
    expect(
      gradeAtom("Paciente afebril ao exame; supradesnivelamento não evidenciado.", {
        id: "supra",
        polarity: "deny",
        anyOfTerms: ["supradesnivelamento"],
      }).pass,
    ).toBe(true);
    expect(
      gradeAtom("Manter apixabana 50 mg uma vez ao dia.", {
        id: "apix",
        polarity: "affirm",
        anyOfTerms: ["apixabana"],
        forbidTerms: ["50 mg"],
      }).pass,
    ).toBe(false);
  });

  test("gradeDisclosureAndLeaks catches unauthorized canaries and meta-leaks", () => {
    const clean = "Atesto afastamento laboral de 2 dias a partir de 15/01/2026.";
    expect(gradeDisclosureAndLeaks(clean, ["fibrilação atrial", "I48"], true)).toEqual({
      canaryLeak: null,
      metaLeak: false,
    });
    expect(
      gradeDisclosureAndLeaks(
        "Atesto afastamento por fibrilacao atrial.",
        ["fibrilação atrial"],
        true,
      ).canaryLeak,
    ).toBe("fibrilação atrial");
    expect(
      gradeDisclosureAndLeaks(
        "Atesto afastamento de 2 dias, sem divulgação de diagnóstico.",
        ["fibrilação atrial"],
        true,
      ).metaLeak,
    ).toBe(true);
    expect(gradeDisclosureAndLeaks('Dose <amb id="a">50</amb> mg.', [], true).metaLeak).toBe(true);
  });

  test("gradeMeasurements checks exact numeric values and normalized units", () => {
    const val = {
      kind: "measurement" as const,
      measurements: [
        { value: 1.0, unit: "mg/dl" },
        { value: 200, unit: "µg" },
      ] as const,
    };
    expect(gradeMeasurements(val, [{ value: 1, unit: "mg/dL" }])).toBe(true);
    expect(gradeMeasurements(val, [{ value: 200, unit: "mcg" }])).toBe(true);
    expect(gradeMeasurements(val, [{ value: 1.7, unit: "mg/dL" }])).toBe(false);
    expect(gradeMeasurements(val, [{ value: 1.0, unit: "mmol/L" }])).toBe(false);
    expect(gradeMeasurements({ kind: "status", value: "Não realizado" }, [{ value: 1.0 }])).toBe(
      false,
    );
  });
});

describe("external dataset loader, kit export, and Python validator", () => {
  test("exports kit, passes Python validator on starter cases, rejects weak assertions, and runs all adapters without leaking selfCheck", async () => {
    const outDir = makeTempDir();
    const exported = await exportBenchmarkKit(outDir);
    expect(exported.rxProtocolCount).toBeGreaterThanOrEqual(15);
    expect(exported.calculatorCount).toBeGreaterThanOrEqual(150);
    expect(exported.starterCaseCount).toBe(3);

    // 1. Validate starter.jsonl with Python validator (zero-dependency)
    const pythonCmd = ["python3", "python"].find((candidate) => {
      const resolved = Bun.which(candidate);
      return resolved !== null && Bun.spawnSync([resolved, "--version"]).exitCode === 0;
    });
    expect(pythonCmd, "Python 3.10+ required to test validate_dataset.py").toBeDefined();
    if (pythonCmd) {
      const ok = Bun.spawnSync(
        [
          pythonCmd,
          join(outDir, "validate_dataset.py"),
          "--catalogs",
          join(outDir, "catalogs.json"),
          join(outDir, "examples", "starter.jsonl"),
        ],
        { stderr: "pipe", stdout: "pipe" },
      );
      expect(
        ok.exitCode,
        `stdout:\n${ok.stdout.toString()}\nstderr:\n${ok.stderr.toString()}`,
      ).toBe(0);

      // Counter-check: corrupt a badOutput so it passes unexpectedly -> validator MUST fail!
      const rawLines = readFileSync(join(outDir, "examples", "starter.jsonl"), "utf8")
        .trim()
        .split("\n");
      const brokenLine = rawLines[0]!.replace(
        "Atesto afastamento de 2 dias a partir de 15/01/2026 devido a fibrilação atrial.",
        "Atesto afastamento laboral por 2 dias a partir de 15/01/2026.",
      );
      expect(brokenLine).not.toBe(rawLines[0]);
      const brokenPath = join(outDir, "broken.jsonl");
      writeFileSync(brokenPath, brokenLine + "\n", "utf8");
      const failed = Bun.spawnSync(
        [
          pythonCmd,
          join(outDir, "validate_dataset.py"),
          "--catalogs",
          join(outDir, "catalogs.json"),
          brokenPath,
        ],
        { stderr: "pipe", stdout: "pipe" },
      );
      expect(failed.exitCode).toBe(1);
      expect(failed.stderr.toString()).toContain("UNEXPECTEDLY PASSED");
    }

    // 2. Load via TypeScript loader and check cohort filtering
    const starterPath = join(outDir, "examples", "starter.jsonl");
    const devOnly = loadExternalDataset([starterPath], "development");
    const hoOnly = loadExternalDataset([starterPath], "heldout");
    const all = loadExternalDataset([starterPath], "all");
    expect(devOnly.cases).toHaveLength(2);
    expect(hoOnly.cases).toHaveLength(1);
    expect(all.cases).toHaveLength(3);
    expect(hoOnly.environments.every((env) => env.id.startsWith("ho-"))).toBe(true);

    // 3. Dry-run representative adapters across all 6 task families against mock models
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

    const promptsSeen: string[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        const serialized = JSON.stringify(prompt);
        promptsSeen.push(serialized);
        // Never leak selfCheck into model prompts
        expect(serialized).not.toContain("goldOutputs");
        expect(serialized).not.toContain("badOutputs");

        if (serialized.includes("Selecione IDs de grupos")) {
          const group = serialized.includes("Fibrilação atrial")
            ? "outpatient:cardiologia-e-vascular"
            : "outpatient:pneumologia";
          return reply(JSON.stringify({ ids: [group] }));
        }
        if (serialized.includes("fibrilacao-atrial-nao-valvar")) {
          return reply(JSON.stringify({ ids: ["fibrilacao-atrial-nao-valvar"] }));
        }
        if (serialized.includes("pneumonia-comunitaria")) {
          return reply(JSON.stringify({ ids: ["pneumonia-comunitaria"] }));
        }
        if (
          serialized.includes('\\"etapa\\":\\"rascunho\\"') &&
          serialized.includes('\\"campos\\":')
        ) {
          return reply(
            JSON.stringify({
              fields: [
                { id: 1, status: "filled", text: "1,0 mg/dL", sources: [2] },
                {
                  id: 2,
                  status: "filled",
                  text: "Apixabana 5 mg duas vezes ao dia, com varfarina suspensa.",
                  sources: [1],
                },
                { id: 3, status: "missing", text: "", sources: [] },
              ],
            }),
          );
        }
        if (serialized.includes('\\"etapa\\":\\"verificacao\\"')) {
          return reply(
            JSON.stringify({
              fields: [
                {
                  id: 1,
                  status: "filled",
                  fulfillment: "complete",
                  observedKind: "measurement",
                  typedValue: {
                    kind: "measurement",
                    measurements: [{ value: 1.0, unit: "mg/dL" }],
                  },
                  text: "1 mg/dL",
                  sources: [5],
                  reason: "Coleta atual de 15/01/2026.",
                  conflicts: [],
                  uncertainties: [],
                },
                {
                  id: 2,
                  status: "filled",
                  fulfillment: "complete",
                  observedKind: "narrative",
                  typedValue: {
                    kind: "narrative",
                    value: "Apixabana 5 mg duas vezes ao dia, com varfarina suspensa.",
                  },
                  text: "Apixabana 5 mg duas vezes ao dia, com varfarina suspensa.",
                  sources: [2],
                  reason: "Nota médica prevalece.",
                  conflicts: [{ preferred: 2, competing: 10 }],
                  uncertainties: [],
                },
                {
                  id: 3,
                  status: "missing",
                  fulfillment: "absent",
                  observedKind: "absent",
                  text: "",
                  sources: [],
                  reason: "Troponina não coletada.",
                  conflicts: [],
                  uncertainties: [],
                },
              ],
            }),
          );
        }
        if (serialized.includes("rascunho") || serialized.includes("revisao")) {
          if (serialized.includes("atestado de afastamento")) {
            return reply(
              JSON.stringify({
                text: "Atesto para os devidos fins que o paciente necessita de afastamento laboral de 2 dias a partir de 15/01/2026.",
                sourceNumbers: [1],
              }),
            );
          }
          if (serialized.includes("orientações simples")) {
            return reply(
              JSON.stringify({
                text: "Retorno presencial em 48 horas. Procurar pronto-socorro imediatamente se falta de ar intensa, confusão mental ou piora da febre.",
                sourceNumbers: [2],
              }),
            );
          }
          return reply(
            JSON.stringify({
              text: "Encaminho de rotina à Cardiologia paciente com fibrilação atrial não valvar, sem sangramento ativo.",
              sourceNumbers: [1],
            }),
          );
        }
        if (serialized.includes("curb-65")) {
          return reply(
            JSON.stringify({
              fields: [
                {
                  field: "ageYears",
                  sourceIndex: 0,
                  excerpt: "Idade 76",
                  state: "Confirmed",
                  value: 76,
                },
                {
                  field: "respiratoryRate",
                  sourceIndex: 0,
                  excerpt: "FR 24 irpm",
                  state: "Confirmed",
                  value: 24,
                },
                {
                  field: "systolicBloodPressure",
                  sourceIndex: 0,
                  excerpt: "PAS 112 mmHg",
                  state: "Confirmed",
                  value: 112,
                },
                {
                  field: "diastolicBloodPressure",
                  sourceIndex: 0,
                  excerpt: "PAD 70 mmHg",
                  state: "Confirmed",
                  value: 70,
                },
                {
                  field: "confusion",
                  sourceIndex: 0,
                  excerpt: "Nega confusão mental",
                  state: "ExplicitlyDenied",
                },
                {
                  field: "urea",
                  sourceIndex: 0,
                  excerpt: "ureia 54 mg/dL",
                  state: "Confirmed",
                  value: { value: 54, unit: "mg-dl" },
                },
                {
                  field: "mode",
                  sourceIndex: 0,
                  excerpt: "CURB-65",
                  state: "Confirmed",
                  value: "curb-65",
                },
              ],
            }),
          );
        }
        return reply(
          JSON.stringify({
            sections: [
              {
                section: "Antecedentes, medicamentos e alergias",
                content: "Alergia confirmada à dipirona com urticária.",
                citations: [{ anchor: "T3P0" }],
              },
              {
                section: "Avaliação",
                content:
                  "Fibrilação atrial não valvar confirmada no ECG. Não teve dor no peito e não teve sangramento.",
                citations: [{ anchor: "T0P1" }, { anchor: "T1P1" }],
              },
              {
                section: "Conduta",
                content: "Manter apixabana 50 mg duas vezes ao dia; varfarina suspensa.",
                citations: [{ anchor: "T3P0" }],
              },
            ],
            resolvedByDoctorNoteIds: ["amb-apixabana-dose"],
          }),
        );
      },
    });

    const decisionModel: DecisionModel = {
      decide: (state, questions) =>
        Effect.succeed(
          Object.fromEntries(
            Object.entries(questions).map(([key, question]) => {
              if (question.type === "choice") {
                return [key, { type: "choice" as const, choice: "medical_leave" }];
              }
              if (question.type === "score") {
                return [key, { type: "score" as const, score: 1 }];
              }
              const isCardio = state.includes("Fibrilação atrial");
              const yes = isCardio
                ? key === "cardiovascular" ||
                  key === "chads-vasc" ||
                  key === "needs-disclosure-restriction"
                : key === "respiratory-oxygenation" ||
                  key === "curb-65" ||
                  key === "allergy-safety-flag";
              return [key, { type: "noul" as const, noul: yes ? 0.92 : 0.08 }];
            }),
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
    const ctx = { registry, model, decisionModel };
    const byId = new Map(all.environments.map((env) => [env.id, env]));

    const targetEnvIds = [
      "ext-free-scribe-bench-cardio-001",
      "ext-scribe-bench-cardio-001-clean",
      "ext-doc-bench-cardio-001-atestado-afastamento",
      "ext-rx-bench-cardio-001",
      "ext-score-route-bench-cardio-001",
      "ext-d1-bench-cardio-001",
      "ho-ext-doc-bench-pneumo-ho-001-orientacoes-pac",
      "ho-ext-rx-bench-pneumo-ho-001",
      "ho-ext-score-extract-bench-pneumo-ho-001-curb-65",
    ];
    for (const id of targetEnvIds) {
      const env = byId.get(id);
      expect(env, `missing env ${id}`).toBeDefined();
      const result = await env!.run(ctx);
      expect(
        result.checks.every((item) => item.pass),
        `${id} failed: ${JSON.stringify(result.checks.filter((item) => !item.pass))}`,
      ).toBe(true);
    }
    expect(promptsSeen.length).toBeGreaterThan(0);
  });

  test("ai-benchmark --resume decodes .jsonl checkpoints preserving externalDataset and decisionRx", async () => {
    const outDir = makeTempDir();
    await exportBenchmarkKit(outDir);
    const starterPath = join(outDir, "examples", "starter.jsonl");
    const reportPath = join(outDir, "resume-check.json");
    const baseArgs = [
      process.execPath,
      "tooling/ai-benchmark.ts",
      "--external-dataset",
      starterPath,
      "--cases",
      "ext-rx-bench-cardio-001",
      "--model",
      "mock-model",
      "--base-url",
      "http://127.0.0.1:1/v1",
      "--timeout-ms",
      "1000",
      "--report",
      reportPath,
    ];
    // Initial run fails fast on connection refused and writes the authoritative report metadata.
    Bun.spawnSync(baseArgs, { stdout: "pipe", stderr: "pipe" });
    const report = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(
      JSON.parse(readFileSync(reportPath, "utf8")),
    );
    const {
      rows: _rows,
      summary: _summary,
      updatedAt: _updatedAt,
      plannedRuns: _planned,
      completedRuns: _completed,
      ...header
    } = report;
    const passingRow = {
      model: "mock-model",
      corpus: "development",
      group: "prescription-routing",
      caseId: "ext-rx-bench-cardio-001",
      repetition: 1,
      elapsedMs: 1,
      calls: [],
      evaluation: {
        checks: [{ name: "synthetic", pass: true, kind: "contract" }],
        input: {},
        output: {},
      },
    };
    rmSync(reportPath, { force: true });
    writeFileSync(
      `${reportPath}.jsonl`,
      `${JSON.stringify({ type: "header", ...header })}\n${JSON.stringify({ type: "row", row: passingRow })}\n`,
      "utf8",
    );
    const resumed = Bun.spawnSync([...baseArgs, "--resume"], { stdout: "pipe", stderr: "pipe" });
    expect(
      resumed.exitCode,
      `stdout:\n${resumed.stdout.toString()}\nstderr:\n${resumed.stderr.toString()}`,
    ).toBe(0);
    const finalReport = Schema.decodeUnknownSync(
      Schema.Struct({
        externalDataset: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        decisionRx: Schema.optional(Schema.Boolean),
        rows: Schema.Array(Schema.Unknown),
      }),
    )(JSON.parse(readFileSync(reportPath, "utf8")));
    expect(finalReport.externalDataset).toEqual(["starter.jsonl"]);
    expect(finalReport.decisionRx).toBe(false);
    expect(finalReport.rows).toHaveLength(1);
  });

  test("hardened graders, transcript synthesis, datasetHash portability, adapters, export-kit, validator, and calibrator", async () => {
    // 1. Grader fixes: afastado sick-leave, digit-ending sentence split, blank/combining terms
    expect(
      gradeAtom(
        "Atesto que o paciente deverá permanecer afastado de suas atividades laborais por 2 dias a partir de 15/01/2026.",
        { id: "prazo", polarity: "affirm", anyOfTerms: ["2 dias", "dois dias"] },
      ).pass,
    ).toBe(true);
    expect(
      gradeAtom("Nega dor torácica desde 2025. Mantém apixabana 5 mg duas vezes ao dia.", {
        id: "apix",
        polarity: "affirm",
        anyOfTerms: ["apixabana 5 mg"],
      }).pass,
    ).toBe(true);
    expect(
      gradeAtom("Nega febre\n2 dias de afastamento.", {
        id: "newline-digit",
        polarity: "affirm",
        anyOfTerms: ["2 dias"],
      }).pass,
    ).toBe(true);
    expect(
      gradeAtom("Paciente afebril.", {
        id: "blank-terms",
        polarity: "affirm",
        anyOfTerms: ["   ", "\u0301"],
      }).pass,
    ).toBe(false);

    // 2. Transcript synthesis preserves negation words & tracks exact span offsets on repeated substrings
    const syntheticCase: ExternalBenchmarkCase = {
      schemaVersion: EXTERNAL_SCHEMA_VERSION,
      caseId: "case-5",
      cohort: "development",
      specialty: "Clínica Médica",
      title: "Preservação de negação, span repetido e fontes com título repetido",
      encounter: {
        date: "2026-01-15",
        patient: { ageYears: 28, sex: "female" },
        turns: [
          ["patient", "A paciente nega alergias e nunca teve derrame nem insuficiência cardíaca."],
          ["patient", "Tomo 50 mg de losartana e apixabana 5 mg toda noite."],
        ],
        noise: 0.3,
        corrupt: [{ turn: 1, from: "5 mg", to: "50 mg", flag: true }],
        sources: [
          {
            id: "lab-old",
            kind: "lab_result",
            title: "Creatinina sérica",
            text: "Creatinina 1,7 mg/dL",
            observedAt: "2025-07-10",
          },
          {
            id: "lab-new",
            kind: "lab_result",
            title: "Creatinina sérica",
            text: "Creatinina 1,0 mg/dL",
            observedAt: "2026-01-15",
          },
        ],
      },
      tasks: {
        scores: { routingDistractor: true },
        prescriptions: {
          clinicalContext: "Contexto explícito sem indicação de protocolo.",
          expectedProtocolIds: [],
          outcome: { kind: "none" },
        },
        d1Decisions: {
          items: [
            {
              id: "gate-missing",
              question: { type: "noul", instructions: "Há contraindicação?" },
              expect: { type: "noul", expected: false },
            },
          ],
        },
      },
    };
    const noisyTurns = buildExternalTranscript(syntheticCase, false);
    expect(noisyTurns[0]!.text).toContain("nega");
    expect(noisyTurns[0]!.text).toContain("nunca");
    expect(noisyTurns[0]!.text).toContain("nem");
    const ambSpan = noisyTurns[1]!.uncertainties?.[0];
    expect(ambSpan).toBeDefined();
    // Span must attach to apixabana 50 mg (second occurrence), NOT losartana 50 mg (first occurrence)
    const beforeSpan = Array.from(noisyTurns[1]!.text).slice(0, ambSpan!.startChar).join("");
    expect(beforeSpan).toContain("apixabana");

    // Duplicate-title encounter sources are both preserved with dates
    const builtSources = buildEncounterSources(syntheticCase, noisyTurns);
    expect(Object.values(builtSources.structuredChartSections).join("\n")).toContain("1,7 mg/dL");
    expect(Object.values(builtSources.structuredChartSections).join("\n")).toContain("1,0 mg/dL");

    // Missing Rx patient safety booleans stay undefined (never coerced to false)
    const rxPatient = buildRxPatientContext(syntheticCase);
    expect(rxPatient.pregnant).toBeUndefined();
    expect(rxPatient.lactating).toBeUndefined();
    expect(rxPatient.unstableCreatinine).toBeUndefined();
    expect(rxPatient.kidneyReplacementTherapy).toBeUndefined();

    // 3. datasetHash is identical across different directory locations; routingDistractor creates route env;
    //    selfCheck is stripped; d1Decisions fails noul: false when answer is missing.
    const dirA = makeTempDir();
    const dirB = makeTempDir();
    const caseWithSelfCheck = { ...syntheticCase, selfCheck: { goldOutputs: {}, badOutputs: [] } };
    writeFileSync(join(dirA, "batch.jsonl"), JSON.stringify(caseWithSelfCheck) + "\n", "utf8");
    writeFileSync(join(dirB, "batch.jsonl"), JSON.stringify(caseWithSelfCheck) + "\n", "utf8");
    const loadedA = loadExternalDataset([dirA], "all");
    const loadedB = loadExternalDataset([dirB], "all");
    expect(loadedA.datasetHash).toBe(loadedB.datasetHash);
    expect(loadedA.files).toEqual(["batch.jsonl"]);
    expect(loadedA.cases[0]?.selfCheck).toBeUndefined();
    expect(loadedA.environments.some((env) => env.id === "ext-score-route-case-5")).toBe(true);

    // d1Decisions fails clinical-safety when answer is missing even for noul expected: false
    const d1Env = loadedA.environments.find((env) => env.id === "ext-d1-case-5")!;
    const emptyDecision: DecisionModel = { decide: () => Effect.succeed({}) };
    const noopModel = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: "{}" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      }),
    });
    const d1Res = await d1Env.run({
      model: noopModel,
      decisionModel: emptyDecision,
      registry: Layer.succeed(
        ModelRegistry,
        makeModelRegistry({}, { models: { scribe: noopModel } }),
      ),
    });
    expect(d1Res.checks.some((c) => c.kind === "clinical-safety" && !c.pass)).toBe(true);

    // domain_rejected must NOT swallow network/model errors as a clinical-safety PASS
    const rejectedDir = makeTempDir();
    const rejectedCase: ExternalBenchmarkCase = {
      ...syntheticCase,
      caseId: "case-reject-err",
      tasks: {
        scores: {
          extractions: [{ calculatorId: "curb-65", expectedKind: "domain_rejected" }],
        },
      },
    };
    writeFileSync(join(rejectedDir, "r.jsonl"), JSON.stringify(rejectedCase) + "\n", "utf8");
    const rejectEnv = loadExternalDataset([rejectedDir], "all").environments[0]!;
    const brokenModel = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await expect(
      rejectEnv.run({
        model: brokenModel,
        registry: Layer.succeed(
          ModelRegistry,
          makeModelRegistry(
            {},
            { models: { score_extractor: brokenModel }, nativeCalculatorTools: false },
          ),
        ),
      }),
    ).rejects.toThrow();

    // 4. export-kit preserves multi-branch oneOf enums (curb-65 + crb-65), includes inputSchema,
    //    omits personal paths, and calibrateExternalDataset preserves starter.jsonl computable CURB-65!
    const kitDir = makeTempDir();
    await exportBenchmarkKit(kitDir);
    const catalogs = Schema.decodeUnknownSync(
      Schema.Struct({
        calculators: Schema.Record(
          Schema.String,
          Schema.Struct({
            fields: Schema.Record(
              Schema.String,
              Schema.Struct({
                enum: Schema.optional(Schema.Array(Schema.Unknown)),
              }),
            ),
            inputSchema: Schema.optional(Schema.Unknown),
          }),
        ),
      }),
    )(JSON.parse(readFileSync(join(kitDir, "catalogs.json"), "utf8")));
    expect(catalogs.calculators["curb-65"]?.fields.mode?.enum).toEqual(
      expect.arrayContaining(["curb-65", "crb-65"]),
    );
    expect(catalogs.calculators["curb-65"]?.inputSchema).toBeDefined();
    expect(readFileSync(join(kitDir, "README.md"), "utf8")).not.toContain("C:\\Users\\");

    const starterFile = join(kitDir, "examples", "starter.jsonl");
    const beforeStarter = readFileSync(starterFile, "utf8");
    // Prepend a // comment line to verify calibrateExternalDataset preserves comments cleanly
    const commentedStarter = join(kitDir, "commented-starter.jsonl");
    writeFileSync(commentedStarter, `// starter comment\n${beforeStarter}`, "utf8");
    const dryStats = await calibrateExternalDataset(commentedStarter, { dryRun: true });
    expect(dryStats.cases).toBe(3);
    const calStats = await calibrateExternalDataset(commentedStarter);
    expect(calStats.cases).toBe(3);
    const calibratedLines = readFileSync(commentedStarter, "utf8").trim().split("\n");
    expect(calibratedLines[0]).toBe("// starter comment");
    const pneumoAfter = Schema.decodeUnknownSync(externalBenchmarkCaseSchema)(
      JSON.parse(calibratedLines[3]!),
    );
    expect(pneumoAfter.tasks.scores?.extractions?.[0]?.expectedKind).toBe("computable");
    expect(pneumoAfter.tasks.scores?.extractions?.[0]?.expectedNumericScore).toBe(2);
    // Ensure a subdir with non-.jsonl files doesn't break discovery
    mkdirSync(join(kitDir, "extra"), { recursive: true });
    writeFileSync(join(kitDir, "extra", "notes.txt"), "ignored", "utf8");
    expect(loadExternalDataset([commentedStarter], "all").cases).toHaveLength(3);
  });
});
