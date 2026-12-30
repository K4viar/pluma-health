import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultStoragePath, localDataHome } from "../../packages/shared/src/local-storage";
import {
  deidentifyWithDetector,
  deidentifyWithModel,
  makeModelRegistry,
  reidentifyText,
} from "@pluma/ai-pipeline";
import { makeGpuScheduler } from "../../packages/server-runtime/src/services/gpu-scheduler";
import { hasNemotronModels } from "../../packages/server-runtime/src/services/nemotron-transcription";
import {
  defaultLocalAiDirectory,
  makeOpenMedPiiBackend,
} from "../../packages/server-runtime/src/services/local-ai-backends";
import {
  PublicClinicianAiSettings,
  type CloudZdrProvider,
} from "@pluma/contracts/ai/provider-config";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import {
  MedCalcHealth,
  MedCalcCatalog,
  MedCalcPriorityCatalog,
  MedCalcBatchEvaluation,
  MedCalcCalculator,
} from "@pluma/contracts/medcalc/http";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { prescriptionListOutputSchema } from "@pluma/contracts/prescription";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import { VaultStatusSchema } from "@pluma/contracts/vault";
import { ZdrPolicyViolationError } from "@pluma/contracts/primitives/errors";
import {
  AcceptedEncounterScore,
  EncounterCaptureSession,
  encounterProposalTimeoutSeconds,
  EncounterTranscript,
  PatientLongitudinalContext,
  VersionedEncounterLabResult,
} from "@pluma/contracts/realtime/encounter-api";
import { YjsSnapshotCommit } from "@pluma/contracts/realtime/yjs-sync";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import {
  AudioReviewTelemetry,
  type AcousticUncertainty,
} from "@pluma/contracts/realtime/audio-stream";
import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import {
  createEncounterRealtimeClient,
  type EncounterRealtimeClient,
} from "../../packages/client-runtime/src/realtime/encounter";
import {
  prepareSyntheticAiReviewResponse,
  readSyntheticReviewResponse,
  confirmSyntheticDocument,
  syntheticReviewWarnings,
} from "../../quality/fixtures/document-review";
import { PlumaApiClient, runSequential, type SyntheticCredentials } from "./client";
import {
  ensureDatasetFixture,
  evaluateWordMetrics,
  type DatasetCaseId,
  type PreparedFixture,
  type WordErrorMetrics,
} from "./dataset";
import {
  assertScenarioPrescription,
  buildCompletionFields,
  syntheticCpf,
  type CaptureMode,
  type ClinicalScenario,
} from "./scenarios";

const proposalTimeoutMs = encounterProposalTimeoutSeconds * 1000;

export interface StageFailure {
  readonly stage: string;
  readonly caseId?: DatasetCaseId;
  readonly check: string;
  readonly message: string;
}

export interface PreflightResult {
  readonly ok: boolean;
  readonly origin: string;
  readonly vaultState: string;
  readonly aiSettings: typeof PublicClinicianAiSettings.Type;
  readonly localLlmReachable: boolean;
  readonly localLlmModels: readonly string[];
  readonly nemotronInstalled: boolean;
  readonly medcalcRuntime: string;
  readonly medcalcCount: number;
  readonly datasetReadyCount: number;
  readonly datasetSources: Readonly<Record<string, number>>;
  readonly failures: readonly StageFailure[];
}

export interface MedCalcStageResult {
  readonly ok: boolean;
  readonly elapsedMs: number;
  readonly calculatorsCount: number;
  readonly priorityCount: number;
  readonly singleEvalScore: number;
  readonly batchCount: number;
  readonly mcpToolsCount: number;
  readonly mcpCallOk: boolean;
  readonly failures: readonly StageFailure[];
}

export interface ZdrStageResult {
  readonly ok: boolean;
  readonly elapsedMs: number;
  readonly httpPolicyProbesPassed: number;
  readonly httpPolicyProbesTotal: number;
  readonly liveDeidPassed: boolean;
  readonly liveDeidElapsedMs: number;
  readonly liveDeidEntityCount: number;
  readonly failClosedLeakBlocked: boolean;
  readonly zdrMiddlewareRoundtripPassed: boolean;
  readonly failures: readonly StageFailure[];
}

export interface CaseStageResult {
  readonly caseId: DatasetCaseId;
  readonly label: string;
  readonly ok: boolean;
  readonly encounterId: string;
  readonly captureMode: CaptureMode;
  readonly reconnectTested: boolean;
  readonly sawReconnect: boolean;
  readonly desktopObservedRecording: boolean;
  readonly elapsedMs: number;
  readonly inputMs: number;
  readonly frames: number;
  readonly interimCount: number;
  readonly firstInterimMs?: number;
  readonly finalizationMs: number;
  readonly finalizedTurns: number;
  readonly refinedTurns: number;
  readonly uncertaintyCount: number;
  readonly clipChecked: boolean;
  readonly acousticSpeakers: number;
  readonly roleReconciliationPassed?: boolean;
  readonly yjsSyncPassed?: boolean;
  readonly labCorrectionPassed?: boolean;
  readonly lifecyclePassed?: boolean;
  readonly metrics: WordErrorMetrics;
  readonly ai?: {
    readonly wsAutoScribeReceived: boolean;
    readonly scribeElapsedMs: number;
    readonly scribeAudioEvidence: number;
    readonly scribeConflicts: number;
    readonly scribeConflictKeptManual: boolean;
    readonly proposedScores: readonly {
      readonly calculatorId: string;
      readonly kind: "partial" | "computable";
      readonly missingCount: number;
      readonly incompleteRejected409: boolean;
      readonly approved: boolean;
      readonly scoreDisplay?: string;
    }[];
    readonly proposedRx: readonly {
      readonly protocolId: string;
      readonly blocked: boolean;
      readonly alertCodes: readonly string[];
      readonly renalEvaluated: boolean;
      readonly adjustedDoses: readonly string[];
      readonly blockedRejected409: boolean;
      readonly approved: boolean;
    }[];
    readonly routingNotes: readonly string[];
  };
  readonly failures: readonly StageFailure[];
}

export interface BrowserStageResult {
  readonly ok: boolean;
  readonly elapsedMs: number;
  readonly encounterId?: string;
  readonly desktopTranscriptVisible: boolean;
  readonly mobileDarkModeActive: boolean;
  readonly mobileNoHorizontalOverflow: boolean;
  readonly keyboardFocusVerified: boolean;
  readonly scribeUiVisible: boolean;
  readonly rxBlockedBannerVisible: boolean;
  readonly consoleErrorCount: number;
  readonly pageErrorCount: number;
  readonly failures: readonly StageFailure[];
}

type RealtimeTranscript = Parameters<Parameters<EncounterRealtimeClient["onTranscript"]>[0]>[0];
type FinalTranscript = Extract<RealtimeTranscript, { kind: "final" }>;
type RefinedTranscript = Extract<RealtimeTranscript, { kind: "refined" }>;
type ProposalEvent = Parameters<Parameters<EncounterRealtimeClient["onProposal"]>[0]>[0];
type SegmentInfo = { readonly id: string; readonly speakerId: string; readonly revision: number };

// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- This Bun-only runner needs its authenticated WebSocket overload, hidden by the shared DOM declarations.
const BunWebSocket = WebSocket as typeof WebSocket & {
  new (url: string | URL, options: Bun.WebSocketOptions): WebSocket;
};

const mockUsage = {
  inputTokens: { total: 12, noCache: 12, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 12, text: 12, reasoning: undefined },
};
const mockFinishReason = { unified: "stop", raw: "stop" } as const;

function defaultNemotronDirectory(): string {
  const fromEnv = process.env.PLUMA_NEMOTRON_DIR?.trim();
  if (fromEnv) return fromEnv;
  return defaultStoragePath(
    localDataHome(process.platform, process.env, homedir(), join),
    "nemotron",
    join,
    process.platform,
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(message)), ms);
    promise.then(resolvePromise, rejectPromise).finally(() => clearTimeout(timer));
  });
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs: number,
  intervalMs: number,
  timeoutMessage: string,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  async function check(): Promise<void> {
    if (predicate()) return;
    if (performance.now() >= deadline) throw new Error(timeoutMessage);
    await Bun.sleep(intervalMs);
    return check();
  }
  return check();
}

function segmentOf(turn: RealtimeTranscript): SegmentInfo | undefined {
  if (!("segment" in turn) || !turn.segment) return undefined;
  return {
    id: turn.segment.id,
    speakerId: turn.segment.speakerId,
    revision: turn.segment.revision,
  };
}

function acousticEvidence({
  status: _status,
  chosenText: _choice,
  resolvedAt: _resolvedAt,
  promoted: _promoted,
  reviewTimeMs: _time,
  ...evidence
}: AcousticUncertainty) {
  return evidence;
}

async function verifyReviewPlayback(
  client: PlumaApiClient,
  path: string,
  spans: readonly AcousticUncertainty[],
  pcm: Uint8Array,
  recordedBytes: number,
) {
  const telemetry = await client.decodeCall(path + "/audio-review/telemetry", AudioReviewTelemetry);
  assert.equal(telemetry.funnel1Count, spans.length, "Contagem de incertezas divergente no cofre.");
  const span = spans[0];
  if (!span) return false;
  const response = await client.fetchWithAuth(
    client.origin + path + "/uncertainties/" + encodeURIComponent(span.id) + "/audio",
    { signal: AbortSignal.timeout(15_000) },
  );
  assert.equal(response.status, 200, "O recorte de áudio deve estar disponível para o médico.");
  assert.equal(response.headers.get("content-type")?.split(";")[0], "audio/wav");
  assert.match(response.headers.get("cache-control") ?? "", /no-store/u);
  const wav = Buffer.from(await response.arrayBuffer());
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16_000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString("ascii", 36, 40), "data");
  const start = Math.max(0, span.startMs - 500) * 32;
  const end = Math.min(recordedBytes, (span.endMs + 500) * 32);
  const expected = Buffer.alloc(end - start);
  expected.set(pcm.subarray(start, end));
  assert.equal(wav.readUInt32LE(40), expected.length);
  assert.equal(wav.length, 44 + expected.length);
  assert(
    wav.subarray(44).equals(expected),
    "O WAV deve conter exatamente o PCM do trecho gravado.",
  );
  return true;
}

function ageYearsFromDob(dateOfBirth: string): number {
  const today = new Date().toISOString().slice(0, 10);
  return (
    Number(today.slice(0, 4)) -
    Number(dateOfBirth.slice(0, 4)) -
    Number(today.slice(5) < dateOfBirth.slice(5))
  );
}

export async function runPreflight(input: {
  readonly client: PlumaApiClient;
  readonly cases: readonly DatasetCaseId[];
  readonly datasetDir: string;
  readonly allowDownload: boolean;
  readonly nemotronDirectory?: string;
}): Promise<{
  readonly preflight: PreflightResult;
  readonly fixtures: Map<DatasetCaseId, PreparedFixture>;
}> {
  const failures: StageFailure[] = [];
  let vaultState = "unknown";
  let aiSettings: typeof PublicClinicianAiSettings.Type = {};
  let localLlmReachable = false;
  let localLlmModels: string[] = [];
  let medcalcRuntime = "unknown";
  let medcalcCount = 0;

  const nemotronDir = input.nemotronDirectory ?? defaultNemotronDirectory();
  const nemotronInstalled =
    existsSync(
      join(nemotronDir, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"),
    ) && hasNemotronModels(nemotronDir);

  try {
    const health = await input.client.decodeCall("/healthz", Schema.Struct({ ok: Schema.Boolean }));
    assert.equal(health.ok, true, "GET /healthz não retornou ok=true");
  } catch (error) {
    failures.push({ stage: "preflight", check: "healthz", message: errorMessage(error) });
  }

  try {
    const status = await input.client.decodeCall("/api/vault/status", VaultStatusSchema);
    vaultState = status.state;
    assert.equal(
      vaultState,
      "unlocked",
      `Cofre precisa estar desbloqueado (estado: ${vaultState})`,
    );
  } catch (error) {
    failures.push({ stage: "preflight", check: "vault_status", message: errorMessage(error) });
  }

  try {
    aiSettings = await input.client.decodeCall("/api/settings/ai", PublicClinicianAiSettings);
    if (!aiSettings.stt) {
      failures.push({
        stage: "preflight",
        check: "ai_settings_stt",
        message: "Nenhum provedor STT configurado em /api/settings/ai.",
      });
    } else if (aiSettings.stt.kind === "nemotron" && !nemotronInstalled) {
      failures.push({
        stage: "preflight",
        check: "nemotron_install",
        message: `Nemotron selecionado, mas instalação incompleta em ${nemotronDir}.`,
      });
    }
  } catch (error) {
    failures.push({ stage: "preflight", check: "ai_settings", message: errorMessage(error) });
  }

  const localBaseUrl =
    (aiSettings.scribe?.kind === "local" ? aiSettings.scribe.baseUrl : undefined) ??
    (aiSettings.score_extractor?.kind === "local"
      ? aiSettings.score_extractor.baseUrl
      : undefined) ??
    (aiSettings.deidentifier?.kind === "local" ? aiSettings.deidentifier.baseUrl : undefined) ??
    (aiSettings.score_router?.kind === "local" ? aiSettings.score_router.baseUrl : undefined) ??
    (aiSettings.rx_selector?.kind === "local" ? aiSettings.rx_selector.baseUrl : undefined);

  if (localBaseUrl) {
    try {
      const normalized = localBaseUrl.replace(/\/+$/u, "");
      const modelsResponse = await fetch(`${normalized}/models`, {
        signal: AbortSignal.timeout(10_000),
      });
      assert(modelsResponse.ok, `GET ${normalized}/models retornou HTTP ${modelsResponse.status}`);
      const payload = Schema.decodeUnknownSync(
        Schema.Struct({
          data: Schema.optional(
            Schema.Array(Schema.Struct({ id: Schema.optional(Schema.String) })),
          ),
        }),
      )(await modelsResponse.json());
      localLlmModels = (payload.data ?? [])
        .map((item) => item.id)
        .filter((id): id is string => typeof id === "string");
      localLlmReachable = localLlmModels.length > 0;
      if (!localLlmReachable) {
        failures.push({
          stage: "preflight",
          check: "local_llm_models",
          message: `Endpoint local ${normalized}/models não anunciou modelos carregados.`,
        });
      }
    } catch (error) {
      failures.push({ stage: "preflight", check: "local_llm", message: errorMessage(error) });
    }
  }

  try {
    const medcalc = await input.client.decodeCall("/api/medcalc/health", MedCalcHealth);
    medcalcRuntime = medcalc.engineRuntime;
    medcalcCount = medcalc.calculatorsCount;
    assert.equal(medcalc.status, "ok", "MedCalc health não retornou status=ok");
    assert(medcalcCount >= 100, `Catálogo MedCalc inesperado: ${medcalcCount}`);
  } catch (error) {
    failures.push({ stage: "preflight", check: "medcalc_health", message: errorMessage(error) });
  }

  const fixtures = new Map<DatasetCaseId, PreparedFixture>();
  const sourceCounts: Record<string, number> = {};
  await runSequential(input.cases, async (caseId) => {
    try {
      const prepared = await ensureDatasetFixture(caseId, {
        datasetDir: input.datasetDir,
        allowDownload: input.allowDownload,
      });
      fixtures.set(caseId, prepared);
      sourceCounts[prepared.source] = (sourceCounts[prepared.source] ?? 0) + 1;
    } catch (error) {
      failures.push({
        stage: "preflight",
        caseId,
        check: "dataset_fixture",
        message: errorMessage(error),
      });
    }
  });

  return {
    preflight: {
      ok: failures.length === 0,
      origin: input.client.origin,
      vaultState,
      aiSettings,
      localLlmReachable,
      localLlmModels,
      nemotronInstalled,
      medcalcRuntime,
      medcalcCount,
      datasetReadyCount: fixtures.size,
      datasetSources: sourceCounts,
      failures,
    },
    fixtures,
  };
}

export async function runMedCalcStage(client: PlumaApiClient): Promise<MedCalcStageResult> {
  const startedAt = performance.now();
  const failures: StageFailure[] = [];
  let calculatorsCount = 0;
  let priorityCount = 0;
  let singleEvalScore = -1;
  let batchCount = 0;
  let mcpToolsCount = 0;
  let mcpCallOk = false;

  try {
    const catalog = await client.decodeCall("/api/medcalc/calculators", MedCalcCatalog);
    calculatorsCount = catalog.count;
    assert(catalog.count >= 100 && catalog.calculators.length === catalog.count);

    const priority = await client.decodeCall("/api/medcalc/priority", MedCalcPriorityCatalog);
    priorityCount = priority.calculators.length;
    assert(priorityCount >= 10, "Esperadas calculadoras prioritárias no catálogo");

    const openapi = await client.decodeCall("/openapi", Schema.Struct({ openapi: Schema.String }));
    assert(openapi.openapi.startsWith("3."), "Documento OpenAPI inválido");
  } catch (error) {
    failures.push({ stage: "medcalc", check: "rest_catalog", message: errorMessage(error) });
  }

  try {
    const evaluated = await client.decodeCall(
      "/api/medcalc/calculators/curb-65/evaluate",
      Schema.Struct({ ok: Schema.Boolean, value: Schema.Struct({ score: Schema.Finite }) }),
      "POST",
      {
        mode: "curb-65",
        urea: { value: 54, unit: "mg-dl" },
        confusion: false,
        respiratoryRate: 24,
        systolicBloodPressure: 108,
        diastolicBloodPressure: 68,
        ageYears: 78,
      },
    );
    assert.equal(evaluated.ok, true, "Avaliação CURB-65 falhou");
    singleEvalScore = evaluated.value.score;
    assert.equal(singleEvalScore, 2, `CURB-65 esperado = 2, obtido = ${singleEvalScore}`);
  } catch (error) {
    failures.push({ stage: "medcalc", check: "rest_evaluate", message: errorMessage(error) });
  }

  try {
    const batch = await client.decodeCall(
      "/api/medcalc/evaluate/batch",
      MedCalcBatchEvaluation,
      "POST",
      {
        items: [
          {
            id: "ckd",
            calculatorId: "clearance-de-creatinina-ckd-epi",
            input: {
              ageYears: 70,
              sex: "female",
              serumCreatinineMgDl: 1.5,
              isPregnant: false,
              hasUnstableCreatinine: false,
            },
          },
          {
            id: "imc",
            calculatorId: "imc-e-superficie-corporal",
            input: { ageYears: 62, heightCm: 162, weightKg: 70 },
          },
          {
            id: "chads",
            calculatorId: "chads-vasc",
            input: {
              congestiveHeartFailure: false,
              hypertension: true,
              ageGroup: "65-74",
              diabetes: true,
              vascularDisease: false,
              strokeTia: false,
              sex: "male",
            },
          },
        ],
      },
    );
    batchCount = batch.count;
    assert.equal(batch.ok, true);
    assert.equal(batch.results.length, 3);
    assert(
      batch.results.every((item) => item.ok),
      "Falha em item do lote MedCalc",
    );
  } catch (error) {
    failures.push({ stage: "medcalc", check: "rest_batch", message: errorMessage(error) });
  }

  try {
    const init = await client.decodeCall(
      "/mcp",
      Schema.Struct({
        result: Schema.optional(
          Schema.Struct({
            serverInfo: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String) })),
          }),
        ),
      }),
      "POST",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      },
    );
    assert.equal(init.result?.serverInfo?.name, "medcalc-lean");

    const ping = await client.decodeCall(
      "/mcp",
      Schema.Struct({ result: Schema.optional(Schema.Unknown) }),
      "POST",
      {
        jsonrpc: "2.0",
        id: 2,
        method: "ping",
      },
    );
    assert(ping.result !== undefined, "MCP ping falhou");

    const toolsList = await client.decodeCall(
      "/mcp",
      Schema.Struct({
        result: Schema.optional(
          Schema.Struct({
            tools: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String }))),
          }),
        ),
      }),
      "POST",
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
      },
    );
    const tools = toolsList.result?.tools ?? [];
    mcpToolsCount = tools.length;
    assert(mcpToolsCount >= 100, `MCP tools/list inesperado: ${mcpToolsCount}`);

    const ckdTool = tools.find((tool) => tool.name.includes("clearance_de_creatinina_ckd_epi"));
    assert(ckdTool, "Ferramenta MCP CKD-EPI não encontrada");
    const toolCall = await client.decodeCall(
      "/mcp",
      Schema.Struct({
        result: Schema.optional(
          Schema.Struct({
            isError: Schema.optional(Schema.Boolean),
            structuredContent: Schema.optional(
              Schema.Struct({ ok: Schema.optional(Schema.Boolean) }),
            ),
          }),
        ),
      }),
      "POST",
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: ckdTool.name,
          arguments: {
            ageYears: 70,
            sex: "female",
            serumCreatinineMgDl: 1.5,
            isPregnant: false,
            hasUnstableCreatinine: false,
          },
        },
      },
    );
    mcpCallOk =
      toolCall.result?.isError === false && toolCall.result?.structuredContent?.ok === true;
    assert(mcpCallOk, "MCP tools/call CKD-EPI falhou");
  } catch (error) {
    failures.push({ stage: "medcalc", check: "mcp_surface", message: errorMessage(error) });
  }

  return {
    ok: failures.length === 0,
    elapsedMs: Math.round(performance.now() - startedAt),
    calculatorsCount,
    priorityCount,
    singleEvalScore,
    batchCount,
    mcpToolsCount,
    mcpCallOk,
    failures,
  };
}

export async function runZdrStage(
  client: PlumaApiClient,
  aiSettings: typeof PublicClinicianAiSettings.Type,
  options: { readonly localAiDirectory?: string; readonly nemotronDirectory?: string } = {},
): Promise<ZdrStageResult> {
  const startedAt = performance.now();
  const failures: StageFailure[] = [];

  const cloudStub: CloudZdrProvider = {
    kind: "cloud_zdr",
    providerId: "unallowlisted-cloud",
    baseUrl: "https://cloud-zdr.example.invalid/v1",
    model: "zdr-synthetic-model",
    apiKeyRef: "SYNTHETIC_UNSET",
    requireDeidentification: true,
    zdrAllowlistId: "missing-allowlist",
  };
  const probes: readonly { readonly name: string; readonly payload: Record<string, unknown> }[] = [
    { name: "reject_cloud_deidentifier", payload: { deidentifier: cloudStub } },
    { name: "reject_cloud_without_local_deidentifier", payload: { scribe: cloudStub } },
    {
      name: "reject_unallowlisted_cloud_with_local_deidentifier",
      payload: {
        deidentifier: {
          kind: "local",
          baseUrl: "http://127.0.0.1:11234/v1",
          model: "inkling-2-mini-sq-10",
        },
        scribe: cloudStub,
      },
    },
    {
      name: "reject_non_loopback_local_deidentifier",
      payload: {
        deidentifier: {
          kind: "local",
          baseUrl: "https://remote-lan.example.invalid/v1",
          model: "remote-model",
        },
      },
    },
    {
      name: "reject_non_loopback_local_stt",
      payload: {
        stt: {
          kind: "local",
          baseUrl: "https://remote-stt.example.invalid/v1",
          model: "remote-whisper",
        },
      },
    },
  ];

  let httpPolicyProbesPassed = 0;
  await runSequential(probes, async (probe) => {
    try {
      const response = await client.requestRaw("/api/settings/ai", {
        method: "PUT",
        body: probe.payload,
        timeoutMs: 15_000,
      });
      const parsedBody =
        typeof response.body === "object" && response.body !== null
          ? (response.body as { readonly code?: string })
          : undefined;
      assert(
        response.status === 400 && parsedBody?.code === "ZdrPolicyViolationError",
        `${probe.name}: esperado HTTP 400 ZdrPolicyViolationError, obtido HTTP ${response.status} (${response.rawText.slice(0, 200)})`,
      );
      httpPolicyProbesPassed++;
    } catch (error) {
      failures.push({ stage: "zdr", check: probe.name, message: errorMessage(error) });
    }
  });

  try {
    const afterProbes = await client.decodeCall("/api/settings/ai", PublicClinicianAiSettings);
    assert.deepEqual(
      afterProbes,
      aiSettings,
      "Probes ZDR inválidos não podem alterar as configurações de IA persistidas.",
    );
  } catch (error) {
    failures.push({ stage: "zdr", check: "settings_unchanged", message: errorMessage(error) });
  }

  let liveDeidPassed = false;
  let liveDeidElapsedMs = 0;
  let liveDeidEntityCount = 0;
  let failClosedLeakBlocked = false;
  let zdrMiddlewareRoundtripPassed = false;

  const syntheticPatientName = "Helena Sintetica";
  const syntheticDoc = "529.982.247-25";
  const contextPii = {
    patientNames: [syntheticPatientName],
    patientIdentifiers: {
      cpf: syntheticDoc,
    },
  };
  const clinicalNoteWithPii = `Paciente ${syntheticPatientName}, CPF ${syntheticDoc}, relata dor no quadril direito.`;

  try {
    const emptyDetector = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: JSON.stringify({ entities: [] }) } as const],
        finishReason: mockFinishReason,
        usage: mockUsage,
        warnings: [],
      }),
    });
    let threwZdr = false;
    try {
      await deidentifyWithModel(clinicalNoteWithPii, emptyDetector, contextPii);
    } catch (error) {
      threwZdr = error instanceof ZdrPolicyViolationError;
    }
    assert(threwZdr, "Desidentificador que omite identificador cadastrado deve falhar fechado.");
    failClosedLeakBlocked = true;
  } catch (error) {
    failures.push({ stage: "zdr", check: "fail_closed_leak", message: errorMessage(error) });
  }

  const deidSetting = aiSettings.deidentifier;
  if (!deidSetting) {
    failures.push({
      stage: "zdr",
      check: "deidentifier_configured",
      message: "Provedor local de desidentificação não configurado em /api/settings/ai.",
    });
  } else {
    try {
      const deidStart = performance.now();
      const zdrAllowlist = [
        {
          id: "dx-zdr-probe",
          providerId: "dx-zdr-spy",
          baseUrl: "https://zdr-spy.example.invalid/v1",
          models: ["spy-model"],
        },
      ];
      let outboundSawPii = false;
      let outboundSawToken = false;
      const middlewarePatient = "Ana Sintetica";
      const middlewarePii = { patientNames: [middlewarePatient] };
      const middlewareNote = `Paciente ${middlewarePatient} refere fadiga.`;
      const cloudSpy = new MockLanguageModelV4({
        doGenerate: async ({ prompt }) => {
          const serialized = JSON.stringify(prompt);
          if (serialized.includes(middlewarePatient)) outboundSawPii = true;
          const tokens = serialized.match(/\[PII_[A-Z]+_\d+\]/gu) ?? [];
          outboundSawToken = tokens.length > 0;
          return {
            content: [
              {
                type: "text",
                text: `Resumo ZDR para ${tokens[0] ?? ""}: fadiga.`,
              } as const,
            ],
            finishReason: mockFinishReason,
            usage: mockUsage,
            warnings: [],
          };
        },
      });
      const spyCloudProvider: CloudZdrProvider = {
        kind: "cloud_zdr",
        providerId: "dx-zdr-spy",
        baseUrl: "https://zdr-spy.example.invalid/v1",
        model: "spy-model",
        apiKeyRef: "DX_SPY_KEY",
        requireDeidentification: true,
        zdrAllowlistId: "dx-zdr-probe",
      };

      if (deidSetting.kind === "openmed_pii") {
        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const scheduler = yield* makeGpuScheduler({ defaultIdleUnloadMs: 0 });
              const detector = yield* makeOpenMedPiiBackend(
                {
                  localAiDirectory: options.localAiDirectory ?? defaultLocalAiDirectory(),
                  nemotronDirectory: options.nemotronDirectory ?? defaultNemotronDirectory(),
                },
                scheduler,
              );
              if (!detector) {
                throw new Error("Modelo local OpenMed PII não encontrado para verificação ZDR.");
              }
              const redacted = yield* Effect.promise(() =>
                deidentifyWithDetector(clinicalNoteWithPii, detector, contextPii),
              );
              liveDeidElapsedMs = Math.round(performance.now() - deidStart);
              liveDeidEntityCount = redacted.map.length;
              for (const secret of [syntheticPatientName, syntheticDoc]) {
                assert(
                  !redacted.text.includes(secret),
                  `PII vazou após desidentificação OpenMed: ${secret}`,
                );
              }
              assert(
                redacted.text.includes("dor no quadril direito"),
                "Conteúdo clínico foi corrompido na desidentificação OpenMed.",
              );
              assert.equal(
                reidentifyText(redacted.text, redacted.map),
                clinicalNoteWithPii,
                "Reidentificação OpenMed não restaurou o texto original exatamente.",
              );
              liveDeidPassed = true;

              const wrappedRegistry = makeModelRegistry(
                {
                  deidentifier: { kind: "openmed_pii" },
                  scribe: spyCloudProvider,
                },
                {
                  allowlist: zdrAllowlist,
                  openMedPiiDetector: detector,
                  models: { scribe: cloudSpy },
                },
              );
              const wrappedModel = yield* wrappedRegistry.get("scribe", middlewarePii);
              const generated = yield* Effect.promise(() =>
                generateText({
                  model: wrappedModel,
                  prompt: middlewareNote,
                  maxRetries: 0,
                  telemetry: { isEnabled: false },
                }),
              );
              assert(!outboundSawPii, "Middleware ZDR vazou PII para o provedor remoto.");
              assert(
                outboundSawToken,
                "Middleware ZDR não enviou tokens [PII_*] ao provedor remoto.",
              );
              assert(
                generated.text.includes(middlewarePatient) && !generated.text.includes("[PII_"),
                `Middleware ZDR não restaurou tokens na resposta: ${generated.text}`,
              );
              zdrMiddlewareRoundtripPassed = true;
            }),
          ),
        );
      } else {
        const registry = makeModelRegistry({
          deidentifier: {
            kind: "local",
            baseUrl: deidSetting.baseUrl,
            model: deidSetting.model,
          },
        });
        const localDeidModel = await Effect.runPromise(registry.get("deidentifier"));
        const redacted = await deidentifyWithModel(clinicalNoteWithPii, localDeidModel, contextPii);
        liveDeidElapsedMs = Math.round(performance.now() - deidStart);
        liveDeidEntityCount = redacted.map.length;
        for (const secret of [syntheticPatientName, syntheticDoc]) {
          assert(!redacted.text.includes(secret), `PII vazou após desidentificação: ${secret}`);
        }
        assert(
          redacted.text.includes("dor no quadril direito"),
          "Conteúdo clínico foi corrompido na desidentificação.",
        );
        assert.equal(
          reidentifyText(redacted.text, redacted.map),
          clinicalNoteWithPii,
          "Reidentificação não restaurou o texto original exatamente.",
        );
        liveDeidPassed = true;

        const wrappedRegistry = makeModelRegistry(
          {
            deidentifier: {
              kind: "local",
              baseUrl: deidSetting.baseUrl,
              model: deidSetting.model,
            },
            scribe: spyCloudProvider,
          },
          {
            allowlist: zdrAllowlist,
            models: { scribe: cloudSpy },
          },
        );
        const wrappedModel = await Effect.runPromise(wrappedRegistry.get("scribe", middlewarePii));
        const generated = await generateText({
          model: wrappedModel,
          prompt: middlewareNote,
          maxRetries: 0,
          telemetry: { isEnabled: false },
        });
        assert(!outboundSawPii, "Middleware ZDR vazou PII para o provedor remoto.");
        assert(outboundSawToken, "Middleware ZDR não enviou tokens [PII_*] ao provedor remoto.");
        assert(
          generated.text.includes(middlewarePatient) && !generated.text.includes("[PII_"),
          `Middleware ZDR não restaurou tokens na resposta: ${generated.text}`,
        );
        zdrMiddlewareRoundtripPassed = true;
      }
    } catch (error) {
      failures.push({ stage: "zdr", check: "live_deidentifier", message: errorMessage(error) });
    }
  }

  return {
    ok: failures.length === 0,
    elapsedMs: Math.round(performance.now() - startedAt),
    httpPolicyProbesPassed,
    httpPolicyProbesTotal: probes.length,
    liveDeidPassed,
    liveDeidElapsedMs,
    liveDeidEntityCount,
    failClosedLeakBlocked,
    zdrMiddlewareRoundtripPassed,
    failures,
  };
}

export async function runCaseStage(input: {
  readonly client: PlumaApiClient;
  readonly fixture: PreparedFixture;
  readonly scenario: ClinicalScenario;
  readonly modeOverride?: "mixed" | CaptureMode;
  readonly pace: number;
  readonly forceReconnect: boolean;
  readonly runAi: boolean;
  readonly expectRefinement: boolean;
  readonly strictRouting: boolean;
  readonly maxWer: number;
  readonly maxCpWer: number;
  readonly log?: (line: string) => void;
}): Promise<CaseStageResult> {
  const { client, fixture, scenario } = input;
  const startedAt = performance.now();
  const failures: StageFailure[] = [];
  const captureMode: CaptureMode =
    input.modeOverride && input.modeOverride !== "mixed"
      ? input.modeOverride
      : scenario.captureMode;
  const reconnect = input.forceReconnect || scenario.reconnect;

  const { patient } = await client.decodeCall("/api/patients", NativePatientOutputSchema, "POST", {
    requestId: crypto.randomUUID(),
    demographics: {
      fullName: `Paciente Sintético ${scenario.caseId} ${crypto.randomUUID().slice(0, 8)}`,
      documentId: syntheticCpf(),
      dateOfBirth: scenario.patient.dateOfBirth,
      sexGender: scenario.patient.sexGender,
    },
  });

  if (scenario.summary) {
    const existing = await client.decodeCall(
      `/api/patients/${patient.id}/clinical-summary`,
      Schema.Struct({
        clinicalSummary: Schema.NullOr(Schema.Struct({ updatedAt: Schema.String })),
      }),
    );
    await client.call(`/api/patients/${patient.id}/clinical-summary`, "PATCH", {
      expectedUpdatedAt: existing.clinicalSummary?.updatedAt ?? new Date().toISOString(),
      ...scenario.summary,
    });
  }

  let appointmentId: string | null = null;
  if (scenario.withAppointment) {
    const { appointment } = await client.decodeCall(
      "/api/appointments",
      Schema.Struct({ appointment: Schema.Struct({ id: Schema.String }) }),
      "POST",
      {
        requestId: crypto.randomUUID(),
        patientId: patient.id,
        patientName: patient.fullName,
        startsAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        durationMinutes: 30,
        reason: `Consulta E2E ${scenario.caseId}`,
        notes: "Agendamento sintético da suíte DX.",
      },
    );
    appointmentId = appointment.id;
  }

  const started = await client.decodeCall(
    "/api/consultations/start",
    consultationOutputSchema,
    "POST",
    {
      patientId: patient.id,
      appointmentId,
      aiPreference: "informed",
    },
  );
  const encounterId = started.consultation.id;
  const encounterPath = `/api/encounters/${encounterId}`;
  const reviewed = scenario.clinicalReview
    ? await client.decodeCall(
        `/api/consultations/${encounterId}`,
        consultationOutputSchema,
        "PATCH",
        {
          expectedUpdatedAt: started.consultation.updatedAt,
          clinicalReview: scenario.clinicalReview,
        },
      )
    : started;

  if (scenario.vitals) {
    await client.call("/api/vital-signs", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      consultationId: encounterId,
      ...scenario.vitals,
    });
  }

  let labCorrectionPassed: boolean | undefined;
  await runSequential(scenario.labs, async (lab) => {
    const created = await client.decodeCall(
      `/api/patients/${patient.id}/labs`,
      VersionedEncounterLabResult,
      "POST",
      {
        requestId: crypto.randomUUID(),
        consultationId: encounterId,
        analyte: lab.analyte,
        value: lab.value,
        unit: lab.unit,
        measuredAt: new Date(Date.now() - 60_000).toISOString(),
      },
    );
    if (lab.correction) {
      const corrected = await client.decodeCall(
        `/api/patients/${patient.id}/labs/${created.id}`,
        VersionedEncounterLabResult,
        "PATCH",
        {
          requestId: crypto.randomUUID(),
          expectedRevision: created.revision,
          expectedSourceHead: created.sourceHead,
          value: lab.correction.value,
          reason: lab.correction.reason,
        },
      );
      assert.equal(corrected.value, lab.correction.value);
      assert(corrected.revision > created.revision, "Revisão do exame não avançou na correção.");
      labCorrectionPassed = true;
    }
  });

  await runSequential(scenario.safety, async (entry) => {
    await client.call("/api/patient-safety", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      category: entry.category,
      label: entry.label,
      details: entry.details,
      status: "active",
    });
  });

  if (scenario.draft) {
    await client.call(`/api/consultations/${encounterId}/draft`, "PATCH", {
      expectedRevision: null,
      ...(scenario.clinicalReview && { clinicalReview: scenario.clinicalReview }),
      title: scenario.draft.title,
      consultationDate: started.consultation.consultationDate,
      reasonForEncounter: scenario.draft.reasonForEncounter,
      assessment: scenario.draft.assessment,
      plan: scenario.draft.plan,
      richTextContentJson: { type: "doc", content: [{ type: "paragraph" }] },
    });
  }

  const wsProposals: {
    readonly scribe: (typeof ScribeDraftProposal.Type)[];
    readonly score: (typeof ScoreProposalCard.Type)[];
    readonly rx: (typeof PrescriptionProposal.Type)[];
  } = { scribe: [], score: [], rx: [] };

  let desktopObservedRecording = false;
  const desktopClient = createEncounterRealtimeClient({
    baseUrl: client.origin,
    encounterId,
    deviceKind: "desktop",
    http: { fetch: client.fetchWithAuth },
    createWebSocket: (url, protocols) =>
      new BunWebSocket(url, {
        protocols,
        headers: { Origin: client.origin, Cookie: client.sessionCookie },
      }),
  });
  desktopClient.onPresence((peer) => {
    if (peer.isRecordingAudio) desktopObservedRecording = true;
  });
  desktopClient.onProposal((event: ProposalEvent) => {
    if (event.kind === "scribe") wsProposals.scribe.push(event.proposal);
    else if (event.kind === "score") wsProposals.score.push(event.proposal);
    else if (event.kind === "rx") wsProposals.rx.push(event.proposal);
  });
  let generationFinished = false;
  desktopClient.onProposalGeneration((event) => {
    if (event.encounterId === encounterId && event.patientId === patient.id)
      generationFinished = event.status !== "generating";
  });

  let captureSocket: WebSocket | undefined;
  let captureClient: EncounterRealtimeClient | undefined;
  let yjsSyncPassed: boolean | undefined;
  let roleReconciliationPassed: boolean | undefined;
  let computedMetrics: WordErrorMetrics | undefined;
  let finalizedCount = 0;
  let acousticSpeakerCount = 0;
  let uncertaintyCount = 0;
  let clipChecked = false;
  let stopAcknowledged = false;

  const wsFinals: FinalTranscript[] = [];
  const refinements = new Map<string, RefinedTranscript>();
  const interimSegments = new Map<string, SegmentInfo>();
  let interimCount = 0;
  let firstInterimMs: number | undefined;
  let finalizationMs = 0;
  let sawReconnect = false;
  let websocketError: string | undefined;
  let streamId: string | undefined;

  const frameBytes = 8000;
  const frameDurationMs = 250;
  const frameCount = Math.ceil(fixture.pcm.byteLength / frameBytes);

  try {
    desktopClient.connect();
    await waitUntil(
      () => desktopClient.getConnectionState() === "connected",
      20_000,
      50,
      "Cliente desktop não conectou ao WebSocket da consulta.",
    );

    const captureToken =
      captureMode === "mobile"
        ? (
            await client.decodeCall(
              `${encounterPath}/capture-session`,
              EncounterCaptureSession,
              "POST",
              {},
            )
          ).token
        : undefined;

    captureClient = createEncounterRealtimeClient({
      baseUrl: client.origin,
      encounterId,
      ...(captureToken !== undefined ? { captureToken } : {}),
      deviceKind: captureMode,
      http: { fetch: client.fetchWithAuth },
      createWebSocket: (url, protocols) => {
        captureSocket = new BunWebSocket(url, {
          protocols,
          headers: {
            Origin: client.origin,
            ...(captureToken ? {} : { Cookie: client.sessionCookie }),
          },
        });
        return captureSocket;
      },
    });

    const activeCapture = captureClient;
    let audioStartedAt = 0;
    let recordingActive = false;

    activeCapture.onConnectionStateChange((state) => {
      if (state === "reconnecting") sawReconnect = true;
    });
    activeCapture.onError((error) => {
      websocketError ??= error.message;
    });
    activeCapture.onTranscript((turn) => {
      if (
        turn.streamId !== streamId ||
        turn.patientId !== patient.id ||
        turn.encounterId !== encounterId
      ) {
        websocketError ??= "Transcrição recebida de outra gravação ou paciente.";
        return;
      }
      if (turn.kind === "final") {
        wsFinals.push(turn);
      } else if (turn.kind === "refined") {
        const final = wsFinals.find((candidate) => candidate.turnId === turn.turnId);
        const differentTurn =
          final?.segment &&
          (turn.speakerId !== final.segment.speakerId ||
            turn.segmentId !== final.segment.id ||
            turn.startedAtMs !== final.startedAtMs ||
            turn.endedAtMs !== final.endedAtMs ||
            turn.sequence !== final.sequence);
        const problems = [
          !final?.segment && "segmento final ausente",
          refinements.has(turn.turnId) && "turno duplicado",
          stopAcknowledged && "evento após ACK de audio.stop",
          differentTurn && "identidade ou intervalo divergente",
          final?.segment && turn.revision <= final.segment.revision && "revisão fora de ordem",
          !turn.refinementMeta && "metadados ausentes",
          turn.refinementMeta?.fallbackUsed && `fallback em ${turn.refinementMeta.latencyMs} ms`,
        ].filter(Boolean);
        if (problems.length) {
          websocketError ??= `Refinamento do segmento ${turn.segmentId}: ${problems.join(", ")}.`;
        }
        refinements.set(turn.turnId, turn);
      } else {
        interimCount++;
        if (recordingActive && firstInterimMs === undefined) {
          firstInterimMs = Math.round(performance.now() - audioStartedAt);
        }
        const segment = segmentOf(turn);
        if (segment) {
          const previous = interimSegments.get(segment.id);
          if (
            previous &&
            (segment.speakerId !== previous.speakerId || segment.revision <= previous.revision)
          ) {
            websocketError ??= "Segmento acústico trocou de voz ou regrediu revisão na prévia.";
          }
          interimSegments.set(segment.id, segment);
        }
      }
    });

    activeCapture.connect();
    await waitUntil(
      () => activeCapture.getConnectionState() === "connected",
      20_000,
      50,
      "Cliente de captura não conectou ao WebSocket da consulta.",
    );

    if (scenario.verifyYjsSync || scenario.yjsNote) {
      const desktopText = scenario.yjsNote ?? `Nota desktop ${scenario.caseId}.`;
      const peerText = ` Complemento captura ${scenario.caseId}.`;
      desktopClient.doc.getText("note").insert(0, desktopText);
      await waitUntil(
        () => activeCapture.doc.getText("note").toJSON().includes(desktopText),
        10_000,
        50,
        "Sincronização Yjs desktop->captura falhou.",
      );
      activeCapture.doc.getText("note").insert(activeCapture.doc.getText("note").length, peerText);
      await waitUntil(
        () => desktopClient.doc.getText("note").toJSON().includes(peerText),
        10_000,
        50,
        "Sincronização Yjs captura->desktop falhou.",
      );
      yjsSyncPassed = true;
    }

    await withTimeout(
      activeCapture.audio.start({
        sampleRateHz: 16_000,
        channels: 1,
        encoding: "pcm_s16le",
        frameDurationMs,
        ttlSeconds: 600,
      }),
      120_000,
      "audio.start não foi confirmado pelo servidor.",
    );
    const startStatus = activeCapture.audio.getStatus();
    assert(startStatus.state !== "idle", "Captura permaneceu ociosa após audio.start.");
    streamId = startStatus.streamId;
    activeCapture.updatePresence({ isRecordingAudio: true });
    audioStartedAt = performance.now();
    recordingActive = true;

    const frameIndices = Array.from({ length: frameCount }, (_, index) => index);
    await runSequential(frameIndices, async (frameIndex) => {
      if (websocketError) throw new Error(websocketError);
      const offset = frameIndex * frameBytes;
      const frame = new Uint8Array(frameBytes);
      frame.set(fixture.pcm.subarray(offset, offset + frameBytes));
      await activeCapture.audio.pushPcmChunk(frame);
      await waitUntil(
        () => {
          if (websocketError) throw new Error(websocketError);
          const status = activeCapture.audio.getStatus();
          if (status.state === "idle") {
            throw new Error("Captura ficou ociosa antes do comando audio.stop.");
          }
          return status.lastAckedSequence >= frameIndex;
        },
        20_000,
        15,
        `Frame ${frameIndex} não recebeu ACK.`,
      );
      if (reconnect && frameIndex + 1 === Math.floor(frameCount / 2)) {
        captureSocket?.close(4000, "Reconexão sintética DX");
      }
      const targetElapsed = (frameIndex + 1) * frameDurationMs * input.pace;
      const waitMs = Math.max(0, audioStartedAt + targetElapsed - performance.now());
      if (waitMs > 0) await Bun.sleep(waitMs);
    });

    recordingActive = false;
    activeCapture.updatePresence({ isRecordingAudio: false });
    const stopStartedAt = performance.now();
    await withTimeout(
      activeCapture.audio.stop(),
      170_000,
      "audio.stop não concluiu a finalização da transcrição.",
    );
    stopAcknowledged = true;
    finalizationMs = Math.round(performance.now() - stopStartedAt);
    if (websocketError) throw new Error(websocketError);
    assert.equal(
      refinements.size,
      input.expectRefinement ? wsFinals.length : 0,
      "Quantidade inesperada de segmentos refinados antes do ACK de audio.stop.",
    );

    if (reconnect) {
      assert(
        sawReconnect && activeCapture.getConnectionState() === "connected",
        "Transporte interrompido não reconectou corretamente.",
      );
    }

    const stored = await client.decodeCall(
      `${encounterPath}/transcripts`,
      Schema.Array(EncounterTranscript),
    );
    assert(wsFinals.length > 0, "Nenhum turno final recebido no WebSocket.");
    assert(interimCount > 0, "Nenhuma prévia interim recebida durante o streaming.");
    assert(interimSegments.size > 0, "Nenhum segmento acústico recebido nas prévias.");
    assert.equal(
      new Set(wsFinals.map((turn) => turn.turnId)).size,
      wsFinals.length,
      "Turno final duplicado no WebSocket.",
    );
    assert.equal(
      stored.length,
      wsFinals.length,
      `Divergência entre turnos persistidos (${stored.length}) e WebSocket (${wsFinals.length}).`,
    );

    const streamedById = new Map(wsFinals.map((turn) => [turn.turnId, turn]));
    for (const persistedTurn of stored) {
      const streamed =
        refinements.get(persistedTurn.turnId) ?? streamedById.get(persistedTurn.turnId);
      assert(streamed, `Turno persistido ${persistedTurn.turnId} não chegou no WebSocket.`);
      assert(persistedTurn.segment, `Segmento acústico ausente no turno ${persistedTurn.turnId}.`);
      assert.equal(
        persistedTurn.text,
        streamed.text,
        "Texto persistido difere do texto em tempo real.",
      );
      assert.equal(persistedTurn.speaker, "unknown", "Voz acústica vazou para o papel clínico.");
      assert.equal(persistedTurn.streamId, streamId);
      assert.equal(persistedTurn.encounterId, encounterId);
      assert.equal(persistedTurn.patientId, patient.id);
      assert.deepEqual(persistedTurn.segment, segmentOf(streamed));
      assert.equal(persistedTurn.startedAtMs, streamed.startedAtMs);
      assert.equal(persistedTurn.endedAtMs, streamed.endedAtMs);
      assert.deepEqual(
        persistedTurn.uncertainties?.map(acousticEvidence),
        streamed.uncertainties?.map(acousticEvidence),
      );
    }
    const uncertainties = stored.flatMap((turn) => turn.uncertainties ?? []);
    uncertaintyCount = uncertainties.length;
    assert.equal(
      new Set(uncertainties.map((item) => item.id)).size,
      uncertaintyCount,
      "ID de incerteza repetido no encontro.",
    );
    if (input.expectRefinement) {
      clipChecked = await verifyReviewPlayback(
        client,
        encounterPath,
        uncertainties,
        fixture.pcm,
        frameCount * frameBytes,
      );
    } else assert.equal(uncertaintyCount, 0, "Uma gravação greedy não deve herdar incertezas.");
    const acousticSpeakerIds = [
      ...new Set(
        stored
          .map((turn) => turn.segment?.speakerId)
          .filter((id): id is string => typeof id === "string"),
      ),
    ];
    assert(
      acousticSpeakerIds.length >= 2,
      `Esperadas ao menos 2 vozes acústicas no diálogo, obtidas ${acousticSpeakerIds.length}.`,
    );

    const ordered = stored.toSorted(
      (a, b) => a.startedAtMs - b.startedAtMs || a.sequence - b.sequence,
    );
    finalizedCount = stored.length;
    acousticSpeakerCount = acousticSpeakerIds.length;
    const metrics = evaluateWordMetrics(
      fixture.reference,
      ordered.map((turn) => ({
        text: turn.text,
        ...(turn.segment ? { speakerId: turn.segment.speakerId } : {}),
      })),
    );
    computedMetrics = metrics;
    if (metrics.wer > input.maxWer) {
      failures.push({
        stage: "cases",
        caseId: scenario.caseId,
        check: "stt_wer",
        message: `WER ${(metrics.wer * 100).toFixed(1)}% acima do limite ${(input.maxWer * 100).toFixed(1)}%.`,
      });
    }
    if (metrics.cpWer > input.maxCpWer) {
      failures.push({
        stage: "cases",
        caseId: scenario.caseId,
        check: "stt_cpwer",
        message: `cpWER ${(metrics.cpWer * 100).toFixed(1)}% acima do limite ${(input.maxCpWer * 100).toFixed(1)}%.`,
      });
    }

    if (scenario.verifyRoleReconciliation) {
      const firstSpeakerTurn = ordered[0];
      const secondSpeakerTurn = ordered.find(
        (turn) => turn.segment?.speakerId !== firstSpeakerTurn?.segment?.speakerId,
      );
      if (firstSpeakerTurn) {
        const updatedFirst = await client.decodeCall(
          `${encounterPath}/transcripts/${firstSpeakerTurn.turnId}`,
          EncounterTranscript,
          "PATCH",
          { speaker: "clinician" },
        );
        assert.equal(updatedFirst.speaker, "clinician");
        assert.equal(updatedFirst.diarizationReconciled, true);
        assert.equal(updatedFirst.segment?.speakerId, firstSpeakerTurn.segment?.speakerId);
      }
      if (secondSpeakerTurn) {
        const updatedSecond = await client.decodeCall(
          `${encounterPath}/transcripts/${secondSpeakerTurn.turnId}`,
          EncounterTranscript,
          "PATCH",
          { speaker: "patient" },
        );
        assert.equal(updatedSecond.speaker, "patient");
        assert.equal(updatedSecond.diarizationReconciled, true);
        assert.equal(updatedSecond.segment?.speakerId, secondSpeakerTurn.segment?.speakerId);
      }
      roleReconciliationPassed = true;
    }

    let aiSummary: CaseStageResult["ai"];
    if (input.runAi) {
      const aiStart = performance.now();
      const persistedTurnIds = new Set<string>(stored.map((turn) => turn.turnId));
      const routingNotes: string[] = [];

      await waitUntil(
        () => wsProposals.scribe.length > 0 || generationFinished,
        proposalTimeoutMs,
        200,
        "Proposta automática do Scribe não chegou via WebSocket.",
      ).catch(() => undefined);
      const wsAutoScribeReceived = wsProposals.scribe.length > 0;

      const scribeProposal =
        wsProposals.scribe.at(-1) ??
        (await client.decodeCall(
          `${encounterPath}/scribe/propose`,
          ScribeDraftProposal,
          "POST",
          {},
          proposalTimeoutMs,
        ));
      const scribeElapsedMs = Math.round(performance.now() - aiStart);
      assert.equal(scribeProposal.encounterId, encounterId);
      assert.equal(scribeProposal.patientId, patient.id);

      const scribeAudioEvidence = scribeProposal.evidence.filter(
        (item) =>
          item.sourceKind === "audio_transcript" &&
          item.sourceId !== null &&
          persistedTurnIds.has(item.sourceId),
      ).length;
      if (scribeAudioEvidence === 0) {
        failures.push({
          stage: "cases",
          caseId: scenario.caseId,
          check: "scribe_audio_evidence",
          message: "Scribe não vinculou nenhuma evidência de audio_transcript aos turnos salvos.",
        });
      }
      const scribeConflictKeptManual = scribeProposal.conflicts.every(
        (conflict) => conflict.resolution === "kept_manual",
      );
      if (!scribeConflictKeptManual) {
        failures.push({
          stage: "cases",
          caseId: scenario.caseId,
          check: "scribe_conflict_resolution",
          message: "Conflito de fonte no Scribe não preservou resolution='kept_manual'.",
        });
      }
      if (scenario.expectScribeConflict && scribeProposal.conflicts.length === 0) {
        const retried = await client.decodeCall(
          `${encounterPath}/scribe/propose`,
          ScribeDraftProposal,
          "POST",
          {},
          proposalTimeoutMs,
        );
        if (retried.conflicts.length > 0) {
          wsProposals.scribe.push(retried);
        } else {
          routingNotes.push(
            "Conflito manual esperado não foi emitido pelo modelo nesta execução (seções novas criadas em vez de sobrepor campos manuais).",
          );
        }
      }

      if (wsAutoScribeReceived && scenario.targetCalculators.length > 0) {
        await waitUntil(
          () => wsProposals.score.length > 0 || generationFinished,
          150_000,
          400,
          "Aguardando propostas automáticas de escores.",
        ).catch(() => undefined);
      }

      const rxProposalsRaw: readonly (typeof PrescriptionProposal.Type)[] =
        wsProposals.rx.length > 0
          ? wsProposals.rx
          : await client
              .decodeCall(
                `${encounterPath}/rx/propose`,
                Schema.Array(PrescriptionProposal),
                "POST",
                {},
                proposalTimeoutMs,
              )
              .catch(async () => {
                await Bun.sleep(15_000);
                return client.decodeCall(
                  `${encounterPath}/rx/propose`,
                  Schema.Array(PrescriptionProposal),
                  "POST",
                  {},
                  proposalTimeoutMs,
                );
              });
      const rxProposals = [
        ...new Map(rxProposalsRaw.map((proposal) => [proposal.proposalId, proposal])).values(),
      ];

      let scoreCardsRaw: readonly (typeof ScoreProposalCard.Type)[] = wsProposals.score;
      if (scoreCardsRaw.length === 0 && scenario.targetCalculators.length > 0) {
        scoreCardsRaw = await client
          .decodeCall(
            `${encounterPath}/scores/propose`,
            Schema.Array(ScoreProposalCard),
            "POST",
            {},
            proposalTimeoutMs,
          )
          .catch(async () => {
            await Bun.sleep(15_000);
            return client.decodeCall(
              `${encounterPath}/scores/propose`,
              Schema.Array(ScoreProposalCard),
              "POST",
              {},
              proposalTimeoutMs,
            );
          });
      }
      const scoreCards = [
        ...new Map(scoreCardsRaw.map((card) => [card.proposalId, card])).values(),
      ];

      const ageYears = ageYearsFromDob(scenario.patient.dateOfBirth);
      const patientSex: "female" | "male" =
        scenario.patient.sexGender === "male" ? "male" : "female";

      const proposedScores = await runSequential(scoreCards, async (card) => {
        let incompleteRejected409 = false;
        let approved = false;
        let scoreDisplay: string | undefined =
          card.kind === "computable" ? card.scoreDisplay : undefined;
        try {
          if (card.kind === "partial") {
            const rejected = await client.requestRaw(`${encounterPath}/scores/approve`, {
              method: "POST",
              body: { proposalId: card.proposalId },
              timeoutMs: 30_000,
            });
            assert.equal(
              rejected.status,
              409,
              `Cartão parcial ${card.calculatorId} deveria recusar aprovação incompleta com HTTP 409 (recebido ${rejected.status}).`,
            );
            incompleteRejected409 = true;
            const specResp = await client.decodeCall(
              `/api/medcalc/calculators/${card.calculatorId}`,
              MedCalcCalculator,
            );
            const completionFields = buildCompletionFields(
              card.proposalId,
              card.missingFields,
              specResp.calculator.inputSchema,
              { ageYears, sex: patientSex },
            );
            const accepted = await client.decodeCall(
              `${encounterPath}/scores/approve`,
              AcceptedEncounterScore,
              "POST",
              { proposalId: card.proposalId, fields: completionFields },
              60_000,
            );
            assert.equal(accepted.factType, "accepted_score");
            assert.equal(accepted.encounterId, encounterId);
            scoreDisplay = accepted.scoreDisplay;
            approved = true;
          } else {
            const accepted = await client.decodeCall(
              `${encounterPath}/scores/approve`,
              AcceptedEncounterScore,
              "POST",
              { proposalId: card.proposalId },
              60_000,
            );
            assert.equal(accepted.factType, "accepted_score");
            assert.equal(accepted.encounterId, encounterId);
            scoreDisplay = accepted.scoreDisplay;
            approved = true;
          }
        } catch (error) {
          failures.push({
            stage: "cases",
            caseId: scenario.caseId,
            check: `score_approve:${card.calculatorId}`,
            message: errorMessage(error),
          });
        }
        return {
          calculatorId: card.calculatorId,
          kind: card.kind,
          missingCount: card.kind === "partial" ? card.missingFields.length : 0,
          incompleteRejected409,
          approved,
          ...(scoreDisplay !== undefined ? { scoreDisplay } : {}),
        };
      });

      if (proposedScores.some((item) => item.approved)) {
        const longitudinal = await client.decodeCall(
          `/api/patients/${patient.id}/longitudinal`,
          PatientLongitudinalContext,
        );
        const expectedApprovedCount = proposedScores.filter((item) => item.approved).length;
        assert(
          longitudinal.acceptedScores.length >= expectedApprovedCount,
          "Escores aprovados não apareceram no contexto longitudinal do paciente.",
        );
      }

      const sendReview = (path: string, method: "GET" | "POST", payload?: unknown) =>
        client.fetchWithAuth(new URL(path, client.origin), {
          method,
          signal: AbortSignal.timeout(60_000),
          ...(payload !== undefined && {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }),
        });
      const listPrescriptions = () =>
        client.decodeCall(
          `/api/prescriptions?patientId=${encodeURIComponent(patient.id)}`,
          prescriptionListOutputSchema,
        );
      const prescriptionFacts = async () => {
        const batches = await Promise.all(
          ["PrescriptionCreated.v1", "PrescriptionUpdated.v1", "PrescriptionReviewed.v1"].map(
            (type) =>
              client.decodeCall(
                `/api/audit-events?patientId=${encodeURIComponent(patient.id)}&type=${encodeURIComponent(type)}&limit=100`,
                auditEventListOutputSchema,
              ),
          ),
        );
        assert(
          batches.every(({ auditEvents }) => auditEvents.length < 100),
          "A trilha sintética excedeu o limite de auditoria necessário para provar ausência de mutação.",
        );
        return batches.flatMap(({ auditEvents }) => auditEvents.map(({ id }) => id)).toSorted();
      };
      const proposedRx = await runSequential(rxProposals, async (proposal) => {
        const alertCodes = proposal.alerts.map((alert) => `${alert.severity}:${alert.code}`);
        const hasBlocking = proposal.alerts.some((alert) => alert.severity === "blocking");
        const adjustedDoses = proposal.medications.map(
          (med) => `${med.dcb} ${med.dose.value} ${med.dose.unit} (${med.frequency})`,
        );
        let blockedRejected409 = false;
        let approved = false;

        try {
          assertScenarioPrescription(scenario, proposal);
          if (hasBlocking || proposal.blocked) {
            assert.equal(proposal.blocked, true, "Alerta bloqueante exige blocked=true.");
            assert.equal(
              proposal.medications.length,
              0,
              "Proposta bloqueada não deve expor medicamentos elegíveis.",
            );
            const before = await listPrescriptions();
            const beforeFacts = await prescriptionFacts();
            // Valid canonical input still must be rejected by the protocol safety gate.
            const rejected = await prepareSyntheticAiReviewResponse(
              sendReview,
              patient.id,
              encounterId,
              { proposalId: proposal.proposalId, quantities: ["1 embalagem"] },
            );
            const errBody: unknown = await rejected.json();
            assert(
              rejected.status === 409 &&
                typeof errBody === "object" &&
                errBody !== null &&
                "code" in errBody &&
                errBody.code === "PrescriptionSafetyBlockedError",
              `Revisão bloqueada esperada HTTP 409 PrescriptionSafetyBlockedError, recebido ${rejected.status} (${JSON.stringify(errBody).slice(0, 200)}).`,
            );
            assert.deepEqual(
              await listPrescriptions(),
              before,
              "Revisão bloqueada não deve registrar receita.",
            );
            assert.deepEqual(
              await prescriptionFacts(),
              beforeFacts,
              "Revisão bloqueada não deve gravar fatos de receita.",
            );
            blockedRejected409 = true;
          } else if (proposal.medications.length > 0) {
            const preferred = proposal.medications.filter((med) => !med.conditional);
            const chosen = preferred.length > 0 ? preferred : [proposal.medications[0]!];
            const quantities = chosen.map(() => "1 caixa");
            const before = await listPrescriptions();
            const beforeFacts = await prescriptionFacts();
            const review = await readSyntheticReviewResponse(
              await prepareSyntheticAiReviewResponse(sendReview, patient.id, encounterId, {
                proposalId: proposal.proposalId,
                selectedMedications: chosen.map((med) => med.dcb),
                quantities,
              }),
            );
            assert.equal(review.snapshot.kind, "prescription");
            assert.equal(review.snapshot.mode, "clinical_record");
            assert.deepEqual(review.snapshot.provenance, {
              kind: "ai_proposal",
              protocolId: proposal.protocolId,
              proposalId: proposal.proposalId,
            });
            const reviewedContent = review.snapshot.content;
            assert(reviewedContent.kind === "prescription");
            assert.deepEqual(
              reviewedContent.medications,
              chosen.map((med, index) => ({
                medicationName: med.dcb,
                dosage: `${med.dose.value} ${med.dose.unit}`,
                route: med.route,
                frequency: med.frequency,
                duration: med.duration,
                quantity: quantities[index],
                instructions: med.instructions ?? "",
              })),
              "A revisão deve preservar os medicamentos, as doses e as quantidades selecionados.",
            );
            assert.deepEqual(
              await listPrescriptions(),
              before,
              "Preparar a revisão não deve registrar receita.",
            );
            assert.deepEqual(
              await prescriptionFacts(),
              beforeFacts,
              "Preparar a revisão não deve gravar fatos de receita.",
            );
            const reviewedWarnings = syntheticReviewWarnings(review);
            for (const { message } of proposal.alerts.filter(
              ({ severity }) => severity === "warning",
            ))
              assert(
                reviewedWarnings.includes(message),
                "Alerta do protocolo ausente na revisão canônica: " + message,
              );
            const issued = await confirmSyntheticDocument(sendReview, review, {
              requestId: crypto.randomUUID(),
              ...(reviewedWarnings.length > 0 && {
                warningOverride: {
                  acknowledged: true,
                  reviewedWarnings,
                  reason: "Alertas revisados pelo profissional na suíte E2E.",
                },
              }),
            });
            assert(issued.kind === "prescription");
            assert.equal(issued.entity.patientId, patient.id);
            assert.equal(issued.entity.consultationId, encounterId);
            assert.equal(issued.entity.protocolId, proposal.protocolId);
            const after = await listPrescriptions();
            assert.equal(after.prescriptions.length, before.prescriptions.length + 1);
            assert(after.prescriptions.some(({ id }) => id === issued.entity.id));
            assert.equal(
              (await prescriptionFacts()).length,
              beforeFacts.length + 1,
              "A confirmação deve gravar exatamente um fato de receita.",
            );
            approved = true;
          }
        } catch (error) {
          failures.push({
            stage: "cases",
            caseId: scenario.caseId,
            check: `rx_approve:${proposal.protocolId}`,
            message: errorMessage(error),
          });
        }
        return {
          protocolId: proposal.protocolId,
          blocked: proposal.blocked,
          alertCodes,
          renalEvaluated:
            proposal.engineStamp.engine === "medcalc-lean" ||
            proposal.alerts.some(({ code }) =>
              ["renal_adjustment", "renal_block", "renal_caution"].includes(code),
            ),
          adjustedDoses,
          blockedRejected409,
          approved,
        };
      });

      if (proposedRx.some((item) => item.approved)) {
        const listed = await client.decodeCall(
          `/api/prescriptions?patientId=${encodeURIComponent(patient.id)}`,
          Schema.Struct({ prescriptions: Schema.Array(Schema.Unknown) }),
        );
        assert(
          listed.prescriptions.length >= proposedRx.filter((item) => item.approved).length,
          "Receitas aprovadas não foram persistidas em /api/prescriptions.",
        );
      }

      for (const expectedCalc of scenario.targetCalculators) {
        if (!proposedScores.some((item) => item.calculatorId === expectedCalc)) {
          const note = `Calculadora alvo '${expectedCalc}' não selecionada (selecionadas: ${proposedScores.map((item) => item.calculatorId).join(", ") || "nenhuma"}).`;
          routingNotes.push(note);
          if (input.strictRouting) {
            failures.push({
              stage: "cases",
              caseId: scenario.caseId,
              check: `strict_score_routing:${expectedCalc}`,
              message: note,
            });
          }
        }
      }

      if (scenario.targetProtocols.length > 0) {
        const matchedAny = scenario.targetProtocols.some((target) =>
          proposedRx.some((item) => item.protocolId === target),
        );
        if (!matchedAny) {
          const note = `Nenhum protocolo alvo [${scenario.targetProtocols.join(", ")}] selecionado (selecionados: ${proposedRx.map((item) => item.protocolId).join(", ") || "nenhum"}).`;
          routingNotes.push(note);
          if (
            input.strictRouting ||
            scenario.expectRxOutcome === "blocked" ||
            scenario.expectRxOutcome === "renal_adjusted"
          ) {
            failures.push({
              stage: "cases",
              caseId: scenario.caseId,
              check: "expected_rx_protocol",
              message: note,
            });
          }
        }
      }

      const finalScribe = wsProposals.scribe.at(-1) ?? scribeProposal;
      aiSummary = {
        wsAutoScribeReceived,
        scribeElapsedMs,
        scribeAudioEvidence,
        scribeConflicts: finalScribe.conflicts.length,
        scribeConflictKeptManual,
        proposedScores,
        proposedRx,
        routingNotes,
      };
    }

    let currentUpdatedAt = reviewed.consultation.updatedAt;
    if (yjsSyncPassed) {
      const committed = await client.decodeCall(
        `${encounterPath}/yjs/snapshot`,
        YjsSnapshotCommit,
        "POST",
        { expectedUpdatedAt: currentUpdatedAt },
      );
      const afterSnap = await client.decodeCall(
        `/api/consultations/${encounterId}`,
        consultationOutputSchema,
      );
      assert.equal(afterSnap.consultation.yjsSnapshotBlobId, committed.snapshotBlobId);
      assert(
        afterSnap.consultation.renderedHtml.includes(scenario.caseId),
        "Snapshot Yjs persistido não contém o texto colaborativo sincronizado.",
      );
      currentUpdatedAt = afterSnap.consultation.updatedAt;
    }

    let lifecyclePassed: boolean | undefined;
    if (scenario.verifyLifecycle) {
      const updated = await client.decodeCall(
        `/api/consultations/${encounterId}`,
        consultationOutputSchema,
        "PATCH",
        {
          expectedUpdatedAt: currentUpdatedAt,
          reasonForEncounter: scenario.completion.reasonForEncounter,
          assessment: scenario.completion.assessment,
          plan: scenario.completion.plan,
        },
      );
      const completed = await client.decodeCall(
        `/api/consultations/${encounterId}/complete`,
        consultationOutputSchema,
        "POST",
        { expectedUpdatedAt: updated.consultation.updatedAt },
      );
      assert.equal(completed.consultation.status, "completed");
      assert(completed.consultation.completedAt !== null);

      const reopened = await client.decodeCall(
        `/api/consultations/${encounterId}/reopen`,
        consultationOutputSchema,
        "POST",
        {
          expectedUpdatedAt: completed.consultation.updatedAt,
          reason: "Revisão complementar automatizada pela suíte DX.",
        },
      );
      assert.equal(reopened.consultation.status, "in_progress");

      const revisions = await client.decodeCall(
        `/api/revisions?entityType=consultation&entityId=${encodeURIComponent(encounterId)}`,
        Schema.Struct({ revisions: Schema.Array(Schema.Unknown) }),
      );
      assert(
        revisions.revisions.length >= 3,
        "Esperadas ao menos 3 revisões no ciclo da consulta.",
      );

      const audit = await client.decodeCall(
        "/api/audit-events?limit=25",
        Schema.Struct({ auditEvents: Schema.Array(Schema.Unknown) }),
      );
      assert(audit.auditEvents.length > 0, "Trilha de auditoria vazia após ciclo da consulta.");
      lifecyclePassed = true;
    }

    input.log?.(
      `[${scenario.caseId}] ok=${failures.length === 0} turns=${stored.length} refined=${refinements.size} spans=${uncertaintyCount} clip=${clipChecked} spk=${acousticSpeakerIds.length} WER=${(metrics.wer * 100).toFixed(1)}% cpWER=${(metrics.cpWer * 100).toFixed(1)}%${aiSummary ? ` scribeEv=${aiSummary.scribeAudioEvidence} conflicts=${aiSummary.scribeConflicts} scores=${aiSummary.proposedScores.length} rx=${aiSummary.proposedRx.length}` : ""}`,
    );
    for (const failure of failures) {
      input.log?.(`[${scenario.caseId}] ${failure.check}: ${failure.message}`);
    }

    return {
      caseId: scenario.caseId,
      label: scenario.label,
      ok: failures.length === 0,
      encounterId,
      captureMode,
      reconnectTested: reconnect,
      sawReconnect,
      desktopObservedRecording,
      elapsedMs: Math.round(performance.now() - startedAt),
      inputMs: fixture.durationMs,
      frames: frameCount,
      interimCount,
      ...(firstInterimMs !== undefined ? { firstInterimMs } : {}),
      finalizationMs,
      finalizedTurns: stored.length,
      refinedTurns: refinements.size,
      uncertaintyCount,
      clipChecked,
      acousticSpeakers: acousticSpeakerIds.length,
      ...(roleReconciliationPassed !== undefined ? { roleReconciliationPassed } : {}),
      ...(yjsSyncPassed !== undefined ? { yjsSyncPassed } : {}),
      ...(labCorrectionPassed !== undefined ? { labCorrectionPassed } : {}),
      ...(lifecyclePassed !== undefined ? { lifecyclePassed } : {}),
      metrics,
      ...(aiSummary !== undefined ? { ai: aiSummary } : {}),
      failures,
    };
  } catch (error) {
    const message = errorMessage(error);
    input.log?.(`[${scenario.caseId}] case_execution: ${message}`);
    failures.push({
      stage: "cases",
      caseId: scenario.caseId,
      check: "case_execution",
      message,
    });
    return {
      caseId: scenario.caseId,
      label: scenario.label,
      ok: false,
      encounterId,
      captureMode,
      reconnectTested: reconnect,
      sawReconnect,
      desktopObservedRecording,
      elapsedMs: Math.round(performance.now() - startedAt),
      inputMs: fixture.durationMs,
      frames: frameCount,
      interimCount,
      ...(firstInterimMs !== undefined ? { firstInterimMs } : {}),
      finalizationMs,
      finalizedTurns: finalizedCount || wsFinals.length,
      refinedTurns: refinements.size,
      uncertaintyCount,
      clipChecked,
      acousticSpeakers:
        acousticSpeakerCount ||
        new Set([...interimSegments.values()].map((segment) => segment.speakerId)).size,
      ...(roleReconciliationPassed !== undefined ? { roleReconciliationPassed } : {}),
      ...(yjsSyncPassed !== undefined ? { yjsSyncPassed } : {}),
      ...(labCorrectionPassed !== undefined ? { labCorrectionPassed } : {}),
      metrics: computedMetrics ?? {
        referenceWords: fixture.reference.length,
        observedWords: 0,
        edits: fixture.reference.length,
        speakerEdits: fixture.reference.length,
        wer: 1,
        cpWer: 1,
      },
      failures,
    };
  } finally {
    captureClient?.dispose();
    desktopClient.dispose();
  }
}

export async function runBrowserStage(input: {
  readonly client: PlumaApiClient;
  readonly credentials: SyntheticCredentials;
  readonly fixture: PreparedFixture;
  readonly runAi: boolean;
}): Promise<BrowserStageResult> {
  const startedAt = performance.now();
  const failures: StageFailure[] = [];
  let encounterId: string | undefined;
  let desktopTranscriptVisible = false;
  let mobileDarkModeActive = false;
  let mobileNoHorizontalOverflow = false;
  let keyboardFocusVerified = false;
  let scribeUiVisible = false;
  let rxBlockedBannerVisible = false;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${input.fixture.wav16kPath}`,
    ],
  });

  const desktopContext = await browser.newContext({
    baseURL: input.client.origin,
    viewport: { width: 1280, height: 800 },
    permissions: ["microphone"],
  });
  const mobileContext = await browser.newContext({
    baseURL: input.client.origin,
    viewport: { width: 390, height: 844 },
    permissions: ["microphone"],
  });

  try {
    const desktop = await desktopContext.newPage();
    desktop.setDefaultTimeout(30_000);
    desktop.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`desktop: ${msg.text()}`);
    });
    desktop.on("pageerror", (error) => pageErrors.push(`desktop: ${error.message}`));

    const { patient } = await input.client.decodeCall(
      "/api/patients",
      NativePatientOutputSchema,
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: `Paciente Browser E2E ${crypto.randomUUID().slice(0, 8)}`,
          documentId: syntheticCpf(),
          dateOfBirth: "1950-05-12",
          sexGender: "female",
        },
      },
    );
    await input.client.call("/api/patient-safety", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      category: "allergy",
      label: "Penicilina",
      details: "Reação anafilática prévia",
      status: "active",
    });
    await input.client.call("/api/vital-signs", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      bloodPressure: "110/70",
      heartRateBpm: 94,
      respiratoryRateBpm: 24,
      temperatureC: 38.2,
      oxygenSaturationPercent: 95,
    });
    const started = await input.client.decodeCall(
      "/api/consultations/start",
      consultationOutputSchema,
      "POST",
      { patientId: patient.id, appointmentId: null, aiPreference: "informed" },
    );
    encounterId = started.consultation.id;
    await input.client.call(`/api/consultations/${encounterId}/draft`, "PATCH", {
      expectedRevision: null,
      title: "Browser E2E PAC",
      consultationDate: started.consultation.consultationDate,
      reasonForEncounter: "Tosse, febre e suspeita de pneumonia adquirida na comunidade (PAC).",
      assessment: "Quadro sugestivo de pneumonia comunitária leve; alérgica à penicilina.",
      plan: "Avaliar protocolo de pneumonia comunitária e revisão clínica.",
      richTextContentJson: { type: "doc", content: [{ type: "paragraph" }] },
    });

    await desktop.goto("/login");
    const passwordInput = desktop.getByLabel("Senha do perfil", { exact: true });
    const usePassword = desktop.getByRole("button", { name: "Usar senha", exact: true });
    const profileGroup = desktop.getByRole("radiogroup", { name: "Perfis locais" });
    await passwordInput.or(profileGroup).first().waitFor({ state: "visible", timeout: 15_000 });
    if (input.credentials.name && (await profileGroup.isVisible().catch(() => false))) {
      const radio = profileGroup.getByRole("radio", {
        name: new RegExp(input.credentials.name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"),
      });
      if ((await radio.count()) > 0) await radio.first().click();
    }
    if (await usePassword.isVisible().catch(() => false)) {
      await usePassword.click();
    }
    const identifierInput = desktop.getByLabel("E-mail ou nome do perfil", { exact: true });
    if (await identifierInput.isVisible().catch(() => false)) {
      await identifierInput.fill(input.credentials.email);
    }
    await passwordInput.fill(input.credentials.password);
    await desktop.getByRole("button", { name: "Entrar", exact: true }).click();
    await desktop.getByRole("heading", { name: "Painel do dia" }).waitFor({ state: "visible" });

    const helpHeading = desktop.getByRole("heading", { name: "Ajuda rápida" });
    if (await helpHeading.isVisible().catch(() => false)) {
      await desktop.getByRole("button", { name: "Fechar" }).click();
    }

    await desktop.goto(`/patients/${patient.id}?tab=consulta`);
    await desktop.getByRole("button", { name: "Parear celular (QR Code)" }).click();
    await desktop.getByTestId("mobile-capture-qr").waitFor({ state: "visible" });
    const captureUrl = await desktop.getByLabel("Link de captura").inputValue();
    assert(captureUrl.includes("captureToken="), "Link de captura QR não contém captureToken.");

    const mobile = await mobileContext.newPage();
    mobile.setDefaultTimeout(30_000);
    await mobile.addInitScript(() => localStorage.setItem("theme", "dark"));
    mobile.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`mobile: ${msg.text()}`);
    });
    mobile.on("pageerror", (error) => pageErrors.push(`mobile: ${error.message}`));

    await mobile.goto(captureUrl);
    const audioToggle = mobile.getByTestId("mobile-audio-toggle");
    await audioToggle.waitFor({ state: "visible" });
    await mobile.getByText("Conectado", { exact: true }).waitFor({ state: "visible" });

    mobileDarkModeActive = await mobile.evaluate(() =>
      document.documentElement.classList.contains("dark"),
    );
    assert(mobileDarkModeActive, "Modo escuro não foi aplicado na captura móvel.");

    mobileNoHorizontalOverflow = await mobile.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 2,
    );
    assert(mobileNoHorizontalOverflow, "Captura móvel apresentou overflow horizontal em 390px.");

    await audioToggle.focus();
    keyboardFocusVerified = await audioToggle.evaluate((el) => document.activeElement === el);
    assert(keyboardFocusVerified, "Foco de teclado não alcançou o botão de gravação móvel.");

    await audioToggle.press("Enter");
    await desktop
      .locator('[data-testid="live-recording-indicator"][data-recording="true"]')
      .waitFor({ state: "visible", timeout: 20_000 });

    await Bun.sleep(10_000);
    await audioToggle.click();
    await desktop
      .locator('[data-testid="live-recording-indicator"][data-recording="false"]')
      .waitFor({ state: "visible", timeout: 90_000 });

    const feedItems = desktop.getByTestId("live-transcript-feed").getByRole("listitem");
    await feedItems.first().waitFor({ state: "visible", timeout: 90_000 });
    desktopTranscriptVisible = (await feedItems.count()) > 0;
    assert(desktopTranscriptVisible, "Transcrição Nemotron não apareceu na interface desktop.");

    if (input.runAi) {
      await desktop.getByRole("button", { name: "Propostas IA", exact: true }).click();
      const scribeHeading = desktop.getByRole("heading", {
        name: "Rascunho clínico para revisão",
      });
      const autoScribeVisible = await scribeHeading
        .waitFor({ state: "visible", timeout: proposalTimeoutMs })
        .then(() => true)
        .catch(() => false);
      if (!autoScribeVisible) {
        await desktop.getByTestId("scribe-merge-button").click();
        await scribeHeading.waitFor({ state: "visible", timeout: proposalTimeoutMs });
      }
      scribeUiVisible = true;

      const pneumoniaCard = desktop.locator('[data-protocol-id="pneumonia-comunitaria"]').last();
      const blockedBanner = pneumoniaCard.getByTestId("rx-blocked-banner");
      const autoBlockedVisible = await blockedBanner
        .waitFor({ state: "visible", timeout: proposalTimeoutMs })
        .then(() => true)
        .catch(() => false);
      if (!autoBlockedVisible) {
        await desktop.getByRole("button", { name: "Sugerir prescrições" }).click();
        await blockedBanner.waitFor({ state: "visible", timeout: proposalTimeoutMs });
      }
      assert.match(await blockedBanner.innerText(), /reação cruzada com amoxicilina/iu);
      rxBlockedBannerVisible = true;
      assert.equal(
        await pneumoniaCard.getByTestId("rx-approve-button").count(),
        0,
        "Botão de aprovação não deve aparecer quando há bloqueio de segurança.",
      );
    }

    if (consoleErrors.length > 0) {
      failures.push({
        stage: "browser",
        check: "console_errors",
        message: consoleErrors.slice(0, 3).join(" | "),
      });
    }
    if (pageErrors.length > 0) {
      failures.push({
        stage: "browser",
        check: "page_errors",
        message: pageErrors.slice(0, 3).join(" | "),
      });
    }
  } catch (error) {
    failures.push({ stage: "browser", check: "browser_e2e", message: errorMessage(error) });
  } finally {
    await Promise.allSettled([desktopContext.close(), mobileContext.close(), browser.close()]);
  }

  return {
    ok: failures.length === 0,
    elapsedMs: Math.round(performance.now() - startedAt),
    ...(encounterId !== undefined ? { encounterId } : {}),
    desktopTranscriptVisible,
    mobileDarkModeActive,
    mobileNoHorizontalOverflow,
    keyboardFocusVerified,
    scribeUiVisible,
    rxBlockedBannerVisible,
    consoleErrorCount: consoleErrors.length,
    pageErrorCount: pageErrors.length,
    failures,
  };
}
