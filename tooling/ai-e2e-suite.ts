import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Schema } from "effect";
import type { ClinicianAiSettings } from "@medsuite/contracts/ai/provider-config";
import {
  PlumaApiClient,
  runSequential,
  spawnDisposableServer,
  SyntheticCredentialsSchema,
  type ManagedServerHandle,
  type SyntheticCredentials,
} from "./ai-e2e/client";
import {
  DATASET_CASE_IDS,
  DATASET_REPO,
  defaultDatasetDirectory,
  isDatasetCaseId,
  type DatasetCaseId,
} from "./ai-e2e/dataset";
import { CLINICAL_SCENARIOS, SUITE_PROFILES } from "./ai-e2e/scenarios";
import {
  runBrowserStage,
  runCaseStage,
  runMedCalcStage,
  runPreflight,
  runZdrStage,
  type BrowserStageResult,
  type CaseStageResult,
  type MedCalcStageResult,
  type PreflightResult,
  type StageFailure,
  type ZdrStageResult,
} from "./ai-e2e/stages";

const SuiteNameSchema = Schema.Literals(["preflight", "medcalc", "zdr", "cases", "browser"]);
type SuiteName = typeof SuiteNameSchema.Type;
const isSuiteName = Schema.is(SuiteNameSchema);

interface SuiteReport {
  readonly schemaVersion: 1;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly elapsedMs: number;
  readonly ok: boolean;
  readonly exitCode: 0 | 1 | 2;
  readonly origin: string;
  readonly datasetRepo: string;
  readonly datasetDir: string;
  readonly selectedCases: readonly DatasetCaseId[];
  readonly selectedSuites: readonly SuiteName[];
  readonly preflight: PreflightResult;
  readonly medcalc?: MedCalcStageResult;
  readonly zdr?: ZdrStageResult;
  readonly cases: readonly CaseStageResult[];
  readonly browser?: BrowserStageResult;
  readonly coverage?: {
    readonly casesPassed: number;
    readonly casesTotal: number;
    readonly aggregateWer: number;
    readonly aggregateCpWer: number;
    readonly totalFinalizedTurns: number;
    readonly scribeAudioEvidenceCases: number;
    readonly scribeConflictKeptManualCount: number;
    readonly scoresApprovedCount: number;
    readonly partialScore409GatesPassed: number;
    readonly rxApprovedCount: number;
    readonly rxBlocked409GatesPassed: number;
    readonly rxRenalEvaluationsCount: number;
    readonly roleReconciliationsPassed: number;
    readonly yjsSyncPassed: number;
    readonly labCorrectionsPassed: number;
    readonly lifecycleCyclesPassed: number;
  };
  readonly failures: readonly StageFailure[];
}

function helpText(): string {
  return `Pluma Health AI E2E DX Suite (${DATASET_REPO})

Ferramenta de DX para agentes e desenvolvedores validarem todo o fluxo E2E de atendimento e IA
usando os 14 áudios públicos (OAW01..OAW14), Nemotron ASR+Diarization, Scribe, Score Router + Lean,
Rx Selector + protocolos determinísticos, desidentificador local + ZDR, MedCalc REST/MCP e navegador.

USO:
  bun run verify:ai-e2e --origin http://127.0.0.1:18878 --credentials /caminho/credenciais.json [opções]
  bun run verify:ai-e2e --spawn --ai-url http://127.0.0.1:11234/v1 --ai-model inkling-2-mini-sq-10 [opções]

ALVO E SEGURANÇA (sempre loopback e credenciais sintéticas .invalid):
  --origin URL              Origem HTTP loopback de um servidor Pluma Health de teste em execução.
  --credentials PATH        JSON com { email, password } sintético (*.invalid) para autenticar.
  --create-vault            Inicializa um cofre sintético vazio no --origin informado.
  --save-credentials PATH   Grava as credenciais sintéticas geradas (modo 0600).
  --spawn                   Sobe um servidor descartável em temp dir (porta efêmera) e encerra ao final.
  --ai-url URL              Base URL OpenAI-compatible local (usado com --spawn ou --create-vault).
  --ai-model MODEL          Nome do modelo local (padrão: inkling-2-mini-sq-10).
  --nemotron-dir PATH       Diretório de instalação do sidecar Nemotron (padrão XDG).

ESCOPO E SUÍTES:
  --list                    Lista a matriz de 14 cenários (OAW01..OAW14) e sai.
  --preflight-only          Executa apenas o diagnóstico de saúde, IA e dataset.
  --profile smoke|full      smoke = 3 casos representativos (OAW01,OAW04,OAW12); full = todos os 14.
  --cases LIST              IDs separados por vírgula (ex: OAW01,OAW04,OAW12) ou 'all' (padrão: all).
  --suites LIST             Subconjunto: preflight,medcalc,zdr,cases,browser (padrão: preflight,medcalc,zdr,cases).
  --browser                 Ativa também a suíte real de navegador Playwright (desktop + mobile + dark mode).
  --skip-ai                 Testa apenas transporte, áudio, diarização e persistência (sem Scribe/Scores/Rx).
  --expect-refinement MODE  Exige "on" ou "off" no WebSocket e no cofre. Por padrão acompanha o Nemotron no --spawn.
  --mode mixed|mobile|desktop  Força canal de captura (padrão: mixed conforme matriz).
  --pace FACTOR             Velocidade de envio do PCM (0.15 rápido, 1.0 tempo real; padrão: 0.2).
  --reconnect               Força queda e reconexão de WebSocket no meio de todos os casos.
  --strict-routing          Exige que o LLM selecione exatamente o protocolo/escore alvo em cada caso.
  --max-wer FLOAT           Limite máximo de WER por áudio (padrão: 0.30).
  --max-cpwer FLOAT         Limite máximo de cpWER por áudio (padrão: 0.35).

DATASET E RELATÓRIOS:
  --dataset-dir PATH        Diretório de cache do dataset (padrão: ~/.cache/pluma-health/datasets/...).
  --no-download             Não baixar arquivos ausentes do HuggingFace.
  --report PATH             Escreve relatório JSON estruturado (sem dados reais de pacientes).
  --json                    Imprime o relatório JSON final em stdout (progresso vai para stderr).
  --help                    Exibe esta ajuda.

CÓDIGOS DE SAÍDA:
  0 = Todas as verificações e invariantes de segurança passaram.
  1 = Uma ou mais asserções E2E falharam (consulte failures[] no relatório).
  2 = Erro de pré-requisito, argumento inválido ou ambiente indisponível.
`;
}

function parseSuites(raw: string | undefined, includeBrowser: boolean): SuiteName[] {
  const base: SuiteName[] = raw
    ? raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => {
          if (!isSuiteName(item)) {
            throw new Error(`Suíte desconhecida: ${item}`);
          }
          return item;
        })
    : ["preflight", "medcalc", "zdr", "cases"];
  if (includeBrowser && !base.includes("browser")) base.push("browser");
  if (!base.includes("preflight")) base.unshift("preflight");
  return base;
}

function parseCases(rawCases: string | undefined, profile: string | undefined): DatasetCaseId[] {
  if (rawCases) {
    if (rawCases === "all") return [...DATASET_CASE_IDS];
    const ids = rawCases
      .split(",")
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean);
    if (ids.length === 0) throw new Error("Lista de casos vazia.");
    return ids.map((id) => {
      if (!isDatasetCaseId(id)) {
        throw new Error(`Caso inválido: ${id}. Valores aceitos: OAW01..OAW14 ou all.`);
      }
      return id;
    });
  }
  if (profile === "smoke") return [...SUITE_PROFILES.smoke];
  if (!profile || profile === "full") return [...SUITE_PROFILES.full];
  throw new Error(`Perfil inválido: ${profile}. Use smoke ou full.`);
}

function printHumanSummary(report: SuiteReport): void {
  const lines: string[] = [];
  lines.push(`\n=== Pluma Health AI E2E Suite (${report.ok ? "PASS" : "FAIL"}) ===`);
  lines.push(
    `Origin: ${report.origin} | Elapsed: ${(report.elapsedMs / 1000).toFixed(1)}s | Exit: ${report.exitCode}`,
  );
  lines.push(
    `Preflight: ${report.preflight.ok ? "OK" : "FAIL"} | Vault: ${report.preflight.vaultState} | MedCalc: ${report.preflight.medcalcRuntime} (${report.preflight.medcalcCount}) | Dataset: ${report.preflight.datasetReadyCount}/${report.selectedCases.length}`,
  );
  if (report.medcalc) {
    lines.push(
      `MedCalc REST+MCP: ${report.medcalc.ok ? "OK" : "FAIL"} (${report.medcalc.elapsedMs}ms) | calc=${report.medcalc.calculatorsCount} batch=${report.medcalc.batchCount} mcpTools=${report.medcalc.mcpToolsCount}`,
    );
  }
  if (report.zdr) {
    lines.push(
      `Deidentifier+ZDR: ${report.zdr.ok ? "OK" : "FAIL"} (${report.zdr.elapsedMs}ms) | httpProbes=${report.zdr.httpPolicyProbesPassed}/${report.zdr.httpPolicyProbesTotal} liveDeid=${report.zdr.liveDeidPassed} (${report.zdr.liveDeidEntityCount} PII, ${report.zdr.liveDeidElapsedMs}ms) leakGuard=${report.zdr.failClosedLeakBlocked} middleware=${report.zdr.zdrMiddlewareRoundtripPassed}`,
    );
  }
  if (report.cases.length > 0) {
    lines.push("\n--- 14-Audio Clinical Cases ---");
    for (const item of report.cases) {
      const scoreSummary = item.ai
        ? item.ai.proposedScores
            .map((s) => `${s.calculatorId}:${s.kind}${s.approved ? "(ok)" : "(fail)"}`)
            .join(",") || "-"
        : "skip";
      const rxSummary = item.ai
        ? item.ai.proposedRx
            .map(
              (r) => `${r.protocolId}:${r.blocked ? "BLOCKED" : r.approved ? "APPROVED" : "open"}`,
            )
            .join(",") || "-"
        : "skip";
      lines.push(
        `  ${item.caseId} [${item.ok ? "PASS" : "FAIL"}] ${item.captureMode}${item.reconnectTested ? "+reconn" : ""} | turns=${item.finalizedTurns} refined=${item.refinedTurns} spans=${item.uncertaintyCount} clip=${item.clipChecked} spk=${item.acousticSpeakers} WER=${(item.metrics.wer * 100).toFixed(1)}% cpWER=${(item.metrics.cpWer * 100).toFixed(1)}% | scribeEv=${item.ai?.scribeAudioEvidence ?? "-"} confl=${item.ai?.scribeConflicts ?? "-"} | scores=[${scoreSummary}] | rx=[${rxSummary}]`,
      );
      if (item.ai?.routingNotes.length) {
        for (const note of item.ai.routingNotes) lines.push(`    note: ${note}`);
      }
    }
  }
  if (report.coverage) {
    lines.push("\n--- Aggregate Coverage ---");
    lines.push(
      `  Cases: ${report.coverage.casesPassed}/${report.coverage.casesTotal} | Aggregate WER: ${(report.coverage.aggregateWer * 100).toFixed(2)}% | Aggregate cpWER: ${(report.coverage.aggregateCpWer * 100).toFixed(2)}% | Turns: ${report.coverage.totalFinalizedTurns}`,
    );
    lines.push(
      `  Scribe audio-grounded cases: ${report.coverage.scribeAudioEvidenceCases} | Scribe conflicts (kept_manual): ${report.coverage.scribeConflictKeptManualCount}`,
    );
    lines.push(
      `  Scores approved: ${report.coverage.scoresApprovedCount} | Partial 409 gates: ${report.coverage.partialScore409GatesPassed}`,
    );
    lines.push(
      `  Rx approved: ${report.coverage.rxApprovedCount} | Rx blocked 409 gates: ${report.coverage.rxBlocked409GatesPassed} | Renal evaluations: ${report.coverage.rxRenalEvaluationsCount}`,
    );
    lines.push(
      `  Role edits: ${report.coverage.roleReconciliationsPassed} | Yjs sync: ${report.coverage.yjsSyncPassed} | Lab corrections: ${report.coverage.labCorrectionsPassed} | Lifecycle complete/reopen: ${report.coverage.lifecycleCyclesPassed}`,
    );
  }
  if (report.browser) {
    lines.push(
      `Browser Playwright: ${report.browser.ok ? "OK" : "FAIL"} (${report.browser.elapsedMs}ms) | transcript=${report.browser.desktopTranscriptVisible} dark=${report.browser.mobileDarkModeActive} mobileLayout=${report.browser.mobileNoHorizontalOverflow} kbdFocus=${report.browser.keyboardFocusVerified} scribeUI=${report.browser.scribeUiVisible} rxBlockedUI=${report.browser.rxBlockedBannerVisible}`,
    );
  }
  if (report.failures.length > 0) {
    lines.push("\n--- Failures ---");
    for (const failure of report.failures) {
      lines.push(
        `  [${failure.stage}${failure.caseId ? `/${failure.caseId}` : ""}] ${failure.check}: ${failure.message}`,
      );
    }
  }
  console.log(lines.join("\n"));
}

function progress(line: string): void {
  process.stderr.write(`${line}\n`);
}

async function main(): Promise<void> {
  const startedAtIso = new Date().toISOString();
  const startedAtMs = performance.now();
  const { values } = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: {
      help: { type: "boolean" },
      list: { type: "boolean" },
      "preflight-only": { type: "boolean" },
      origin: { type: "string" },
      credentials: { type: "string" },
      "create-vault": { type: "boolean" },
      "save-credentials": { type: "string" },
      spawn: { type: "boolean" },
      "ai-url": { type: "string" },
      "ai-model": { type: "string", default: "inkling-2-mini-sq-10" },
      "nemotron-dir": { type: "string" },
      "local-ai-dir": { type: "string" },
      "legacy-single-llm": { type: "boolean" },
      profile: { type: "string" },
      cases: { type: "string" },
      suites: { type: "string" },
      browser: { type: "boolean" },
      "skip-ai": { type: "boolean" },
      "expect-refinement": { type: "string" },
      mode: { type: "string", default: "mixed" },
      pace: { type: "string", default: "0.2" },
      reconnect: { type: "boolean" },
      "strict-routing": { type: "boolean" },
      "max-wer": { type: "string", default: "0.30" },
      "max-cpwer": { type: "string", default: "0.35" },
      "dataset-dir": { type: "string" },
      "no-download": { type: "boolean" },
      report: { type: "string" },
      json: { type: "boolean" },
    },
  });

  if (values.help) {
    console.log(helpText());
    return;
  }

  if (values.list) {
    const entries = DATASET_CASE_IDS.map((caseId) => {
      const scenario = CLINICAL_SCENARIOS[caseId];
      return {
        caseId,
        label: scenario.label,
        captureMode: scenario.captureMode,
        reconnect: scenario.reconnect,
        expectScribeConflict: scenario.expectScribeConflict,
        targetCalculators: scenario.targetCalculators,
        targetProtocols: scenario.targetProtocols,
        expectRxOutcome: scenario.expectRxOutcome,
        verifyYjsSync: scenario.verifyYjsSync,
        verifyLifecycle: scenario.verifyLifecycle,
      };
    });
    if (values.json) {
      console.log(
        JSON.stringify({ datasetRepo: DATASET_REPO, profiles: SUITE_PROFILES, entries }, null, 2),
      );
    } else {
      console.log(`Dataset: ${DATASET_REPO} (${entries.length} casos)\n`);
      for (const item of entries) {
        console.log(
          `${item.caseId} | ${item.captureMode.padEnd(7)} | ${item.label} | scores=[${item.targetCalculators.join(",") || "-"}] | rx=[${item.targetProtocols.join(",") || "-"}] (${item.expectRxOutcome})`,
        );
      }
    }
    return;
  }

  const pace = Number(values.pace);
  const maxWer = Number(values["max-wer"]);
  const maxCpWer = Number(values["max-cpwer"]);
  if (!Number.isFinite(pace) || pace < 0 || pace > 5) {
    throw new Error(`--pace inválido: ${values.pace}`);
  }
  if (!Number.isFinite(maxWer) || maxWer <= 0 || maxWer > 1) {
    throw new Error(`--max-wer inválido: ${values["max-wer"]}`);
  }
  if (!Number.isFinite(maxCpWer) || maxCpWer <= 0 || maxCpWer > 1) {
    throw new Error(`--max-cpwer inválido: ${values["max-cpwer"]}`);
  }
  const mode = values.mode;
  if (mode !== "mixed" && mode !== "mobile" && mode !== "desktop") {
    throw new Error(`--mode inválido: ${mode}`);
  }

  const selectedCases = parseCases(values.cases, values.profile);
  const selectedSuites: SuiteName[] = values["preflight-only"]
    ? ["preflight"]
    : parseSuites(values.suites, Boolean(values.browser));
  const datasetDir = values["dataset-dir"]
    ? resolve(values["dataset-dir"])
    : defaultDatasetDirectory();
  const runAi = !values["skip-ai"];
  const refinement = values["expect-refinement"];
  if (refinement !== undefined && refinement !== "on" && refinement !== "off")
    throw new Error("--expect-refinement deve ser on ou off.");

  if (!values.spawn && !values.origin) {
    throw new Error("Informe --origin URL (com --credentials ou --create-vault) ou use --spawn.");
  }
  if (values.spawn && values.origin) {
    throw new Error("Use --spawn OU --origin, não ambos simultaneamente.");
  }
  if (!values.spawn && Boolean(values.credentials) === Boolean(values["create-vault"])) {
    throw new Error(
      "Com --origin, informe exatamente um entre --credentials PATH ou --create-vault.",
    );
  }

  let managed: ManagedServerHandle | undefined;
  const stopManaged = () => {
    void managed?.shutdown();
  };
  process.once("SIGINT", stopManaged);
  process.once("SIGTERM", stopManaged);

  try {
    let targetOrigin = values.origin ?? "";
    if (values.spawn) {
      progress("[setup] Iniciando servidor Pluma Health descartável...");
      managed = await spawnDisposableServer({
        ...(values["nemotron-dir"] ? { nemotronDirectory: resolve(values["nemotron-dir"]) } : {}),
        ...(values["local-ai-dir"] ? { localAiDirectory: resolve(values["local-ai-dir"]) } : {}),
      });
      targetOrigin = managed.origin;
      progress(`[setup] Servidor pronto em ${targetOrigin} (PID ${managed.pid})`);
    }

    const client = new PlumaApiClient(targetOrigin);
    let activeCredentials: SyntheticCredentials;

    if (values.spawn || values["create-vault"]) {
      const localLlm =
        runAi && values["ai-url"]
          ? { kind: "local" as const, baseUrl: values["ai-url"], model: values["ai-model"] }
          : undefined;
      const useSpecialized = runAi && !values["legacy-single-llm"];
      const aiConfig: ClinicianAiSettings = {
        stt: { kind: "nemotron" },
        ...(useSpecialized
          ? {
              deidentifier: { kind: "openmed_pii" as const },
              score_router: { kind: "d1_2b" as const },
              rx_selector: { kind: "d1_2b" as const },
              ...(localLlm ? { scribe: localLlm, score_extractor: localLlm } : {}),
            }
          : localLlm
            ? {
                deidentifier: localLlm,
                scribe: localLlm,
                score_extractor: localLlm,
                rx_selector: localLlm,
              }
            : {}),
      };
      const bootstrapped = await client.bootstrapDisposableVault({
        aiSettings: aiConfig,
        ...(values["save-credentials"]
          ? { saveCredentialsPath: resolve(values["save-credentials"]) }
          : {}),
      });
      activeCredentials = bootstrapped.credentials;
    } else {
      const credPath = resolve(values.credentials!);
      if (!existsSync(credPath)) {
        throw new Error(`Arquivo de credenciais não encontrado: ${credPath}`);
      }
      const parsed = Schema.decodeUnknownSync(SyntheticCredentialsSchema)(
        JSON.parse(readFileSync(credPath, "utf8")),
      );
      activeCredentials = parsed;
      await client.signIn(activeCredentials);
    }

    progress(`[preflight] Verificando ambiente e preparando ${selectedCases.length} áudios...`);
    const { preflight, fixtures } = await runPreflight({
      client,
      cases: selectedCases,
      datasetDir,
      allowDownload: !values["no-download"],
      ...(values["nemotron-dir"] ? { nemotronDirectory: resolve(values["nemotron-dir"]) } : {}),
    });

    const allFailures: StageFailure[] = [...preflight.failures];
    const expectRefinement = refinement
      ? refinement === "on"
      : preflight.aiSettings.stt?.kind === "nemotron" &&
        (!values.spawn || (process.env.PEP_LOCAL_REFINEMENT_ENABLED ?? "1") === "1");
    let medcalc: MedCalcStageResult | undefined;
    let zdr: ZdrStageResult | undefined;
    let caseResults: CaseStageResult[] = [];
    let browserResult: BrowserStageResult | undefined;

    if (preflight.ok && !values["preflight-only"]) {
      if (selectedSuites.includes("medcalc")) {
        progress("[medcalc] Validando REST, batch e MCP do motor Lean nativo...");
        medcalc = await runMedCalcStage(client);
        allFailures.push(...medcalc.failures);
      }

      if (selectedSuites.includes("zdr") && runAi) {
        progress("[zdr] Validando política ZDR fail-closed e desidentificador local...");
        zdr = await runZdrStage(client, preflight.aiSettings, {
          ...(values["local-ai-dir"] ? { localAiDirectory: resolve(values["local-ai-dir"]) } : {}),
          ...(values["nemotron-dir"] ? { nemotronDirectory: resolve(values["nemotron-dir"]) } : {}),
        });
        allFailures.push(...zdr.failures);
      }

      if (selectedSuites.includes("cases")) {
        progress(`[cases] Executando ${selectedCases.length} casos clínicos do dataset...`);
        caseResults = await runSequential(selectedCases, async (caseId, index) => {
          const fixture = fixtures.get(caseId);
          if (!fixture) {
            throw new Error(`Fixture ausente para ${caseId}`);
          }
          const scenario = CLINICAL_SCENARIOS[caseId];
          progress(`[cases ${index + 1}/${selectedCases.length}] ${caseId}: ${scenario.label}`);
          return runCaseStage({
            client,
            fixture,
            scenario,
            modeOverride: mode,
            pace,
            forceReconnect: Boolean(values.reconnect),
            runAi,
            expectRefinement,
            strictRouting: Boolean(values["strict-routing"]),
            maxWer,
            maxCpWer,
            log: progress,
          });
        });
        for (const item of caseResults) allFailures.push(...item.failures);
      }

      if (selectedSuites.includes("browser")) {
        const browserFixture = fixtures.get("OAW02") ?? [...fixtures.values()][0];
        if (!browserFixture) {
          allFailures.push({
            stage: "browser",
            check: "browser_fixture",
            message: "Nenhum áudio preparado disponível para a suíte de navegador.",
          });
        } else {
          progress(
            `[browser] Validando UI real no Playwright com áudio ${browserFixture.caseId}...`,
          );
          browserResult = await runBrowserStage({
            client,
            credentials: activeCredentials,
            fixture: browserFixture,
            runAi,
          });
          allFailures.push(...browserResult.failures);
        }
      }
    }

    let coverage: SuiteReport["coverage"];
    if (caseResults.length > 0) {
      const totalRefWords = caseResults.reduce((sum, item) => sum + item.metrics.referenceWords, 0);
      const totalEdits = caseResults.reduce((sum, item) => sum + item.metrics.edits, 0);
      const totalSpeakerEdits = caseResults.reduce(
        (sum, item) => sum + item.metrics.speakerEdits,
        0,
      );
      const scribeAudioEvidenceCases = caseResults.filter(
        (item) => (item.ai?.scribeAudioEvidence ?? 0) > 0,
      ).length;
      const scribeConflictKeptManualCount = caseResults.reduce(
        (sum, item) =>
          sum + (item.ai?.scribeConflictKeptManual ? (item.ai?.scribeConflicts ?? 0) : 0),
        0,
      );
      const scoresApprovedCount = caseResults.reduce(
        (sum, item) => sum + (item.ai?.proposedScores.filter((s) => s.approved).length ?? 0),
        0,
      );
      const partialScore409GatesPassed = caseResults.reduce(
        (sum, item) =>
          sum + (item.ai?.proposedScores.filter((s) => s.incompleteRejected409).length ?? 0),
        0,
      );
      const rxApprovedCount = caseResults.reduce(
        (sum, item) => sum + (item.ai?.proposedRx.filter((r) => r.approved).length ?? 0),
        0,
      );
      const rxBlocked409GatesPassed = caseResults.reduce(
        (sum, item) => sum + (item.ai?.proposedRx.filter((r) => r.blockedRejected409).length ?? 0),
        0,
      );
      const rxRenalEvaluationsCount = caseResults.reduce(
        (sum, item) => sum + (item.ai?.proposedRx.filter((r) => r.renalEvaluated).length ?? 0),
        0,
      );

      coverage = {
        casesPassed: caseResults.filter((item) => item.ok).length,
        casesTotal: caseResults.length,
        aggregateWer: totalRefWords > 0 ? totalEdits / totalRefWords : 0,
        aggregateCpWer: totalRefWords > 0 ? totalSpeakerEdits / totalRefWords : 0,
        totalFinalizedTurns: caseResults.reduce((sum, item) => sum + item.finalizedTurns, 0),
        scribeAudioEvidenceCases,
        scribeConflictKeptManualCount,
        scoresApprovedCount,
        partialScore409GatesPassed,
        rxApprovedCount,
        rxBlocked409GatesPassed,
        rxRenalEvaluationsCount,
        roleReconciliationsPassed: caseResults.filter((item) => item.roleReconciliationPassed)
          .length,
        yjsSyncPassed: caseResults.filter((item) => item.yjsSyncPassed).length,
        labCorrectionsPassed: caseResults.filter((item) => item.labCorrectionPassed).length,
        lifecycleCyclesPassed: caseResults.filter((item) => item.lifecyclePassed).length,
      };

      const isFullRun = selectedCases.length === DATASET_CASE_IDS.length;
      if (isFullRun && expectRefinement && !caseResults.some((item) => item.clipChecked)) {
        allFailures.push({
          stage: "coverage",
          check: "acoustic_review_playback",
          message: "Nenhum recorte de áudio de incerteza foi reproduzido na matriz FIAP.",
        });
      }
      if (runAi && isFullRun) {
        if (scoresApprovedCount < 1) {
          allFailures.push({
            stage: "coverage",
            check: "scores_approved",
            message: "Nenhum escore MedCalc foi proposto e aprovado em toda a suíte de 14 casos.",
          });
        }
        if (rxApprovedCount < 1) {
          allFailures.push({
            stage: "coverage",
            check: "rx_approved",
            message:
              "Nenhuma prescrição elegível foi proposta e aprovada em toda a suíte de 14 casos.",
          });
        }
        if (rxBlocked409GatesPassed < 1) {
          allFailures.push({
            stage: "coverage",
            check: "rx_blocked_409",
            message: "Nenhum bloqueio de segurança Rx (HTTP 409) foi exercitado em toda a suíte.",
          });
        }
        if (rxRenalEvaluationsCount < 1) {
          allFailures.push({
            stage: "coverage",
            check: "rx_renal_evaluation",
            message: "Nenhum cálculo ou regra de ajuste renal foi exercitado nos protocolos Rx.",
          });
        }
      }
    }

    const ok = preflight.ok && allFailures.length === 0;
    const exitCode: 0 | 1 | 2 = !preflight.ok ? 2 : ok ? 0 : 1;

    const report: SuiteReport = {
      schemaVersion: 1,
      startedAt: startedAtIso,
      completedAt: new Date().toISOString(),
      elapsedMs: Math.round(performance.now() - startedAtMs),
      ok,
      exitCode,
      origin: client.origin,
      datasetRepo: DATASET_REPO,
      datasetDir,
      selectedCases,
      selectedSuites,
      preflight,
      ...(medcalc !== undefined ? { medcalc } : {}),
      ...(zdr !== undefined ? { zdr } : {}),
      cases: caseResults,
      ...(browserResult !== undefined ? { browser: browserResult } : {}),
      ...(coverage !== undefined ? { coverage } : {}),
      failures: allFailures,
    };

    if (values.report) {
      writeFileSync(resolve(values.report), `${JSON.stringify(report, null, 2)}\n`, {
        mode: 0o600,
      });
    }

    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanSummary(report);
    }
    process.exitCode = exitCode;
  } finally {
    process.removeListener("SIGINT", stopManaged);
    process.removeListener("SIGTERM", stopManaged);
    await managed?.shutdown();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `Erro de execução na suíte AI E2E: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 2;
});
