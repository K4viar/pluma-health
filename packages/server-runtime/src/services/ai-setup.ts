import type {
  AiServiceStatusItem,
  AiServicesStatus,
  AiSetupStatus,
  ClinicianAiSettings,
} from "@pluma/contracts/ai/provider-config";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  defaultLocalAiDirectory,
  findLlamaServerBinary,
  findPythonBinary,
  type LocalAiRuntimeOptions,
} from "./local-ai-backends";
import { hasNemotronModels } from "./nemotron-transcription";

const developmentEndpoints = [
  "http://127.0.0.1:47831/v1",
  "http://127.0.0.1:11234/v1",
  "http://127.0.0.1:8080/v1",
];

type EndpointProbe = {
  reachable: boolean;
  models: string[];
  detail?: string;
};

function shortEndpoint(baseUrl: string): string {
  const parsed = URL.parse(baseUrl);
  return parsed ? parsed.host : baseUrl;
}

async function probeLocalEndpoint(baseUrl: string, signal: AbortSignal): Promise<EndpointProbe> {
  const normalized = baseUrl.replace(/\/$/u, "");
  try {
    const response = await fetch(normalized + "/models", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
      redirect: "error",
      proxy: false,
    });
    if (response.ok) {
      const data: unknown = await response.json().catch(() => null);
      if (data && typeof data === "object" && "data" in data && Array.isArray(data.data)) {
        const models = [
          ...new Set(
            data.data
              .slice(0, 40)
              .flatMap((entry: unknown) =>
                entry &&
                typeof entry === "object" &&
                "id" in entry &&
                typeof entry.id === "string" &&
                entry.id.trim() &&
                entry.id.length <= 200
                  ? [entry.id]
                  : [],
              ),
          ),
        ];
        return models.length
          ? { reachable: true, models }
          : { reachable: true, models, detail: "O servidor não anunciou modelos." };
      }
      return {
        reachable: true,
        models: [],
        detail: "O servidor não informou os modelos disponíveis.",
      };
    }
    await response.body?.cancel();
    if (response.status === 404 || response.status === 405) {
      const parsed = URL.parse(normalized);
      const fallbackUrl = parsed ? `${parsed.origin}/health` : normalized;
      const fallback = await fetch(fallbackUrl, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]),
        redirect: "error",
        proxy: false,
      });
      await fallback.body?.cancel();
      return fallback.ok
        ? { reachable: true, models: [], detail: "Servidor online. Modelo ainda não verificado." }
        : { reachable: false, models: [] };
    }
    if (response.status === 401 || response.status === 403)
      return {
        reachable: true,
        models: [],
        detail: "O servidor exige autenticação para listar modelos.",
      };
    return { reachable: false, models: [] };
  } catch {
    return { reachable: false, models: [] };
  }
}

function hasCheckpoint(directory: string, folder: string): boolean {
  const modelDir = join(directory, folder);
  return ["model_config.yaml", "model_weights.ckpt"].every((file) =>
    existsSync(join(modelDir, file)),
  );
}

function inspectLocalInstallations(options: LocalAiRuntimeOptions) {
  const dir = options.localAiDirectory ?? defaultLocalAiDirectory();
  const python =
    process.platform === "win32" ? join("Scripts", "python.exe") : join("bin", "python");
  const managed = options.managedResources;
  const managedNemotron = managed?.resolveNemotron();
  const nemotronModelsDir =
    managedNemotron?.models ??
    (options.nemotronDirectory ? join(options.nemotronDirectory, "models") : undefined);
  const nemotronPythonOk = Boolean(
    managedNemotron
      ? existsSync(managedNemotron.python)
      : options.nemotronDirectory && existsSync(join(options.nemotronDirectory, "venv", python)),
  );
  const nemotronAsr = Boolean(
    nemotronPythonOk &&
    nemotronModelsDir &&
    hasCheckpoint(nemotronModelsDir, "nemotron-3.5-asr-streaming-0.6b"),
  );
  const nemotronDiar = Boolean(
    nemotronPythonOk &&
    nemotronModelsDir &&
    hasCheckpoint(nemotronModelsDir, "Nemotron-3-Diarization"),
  );
  const d1_2b = Boolean(
    managed?.manager.installation("scores") ||
    (existsSync(join(dir, "models", "d1-2b", "d1-2B-Q8_0.gguf")) &&
      findLlamaServerBinary(dir, options.llamaServerBinary)),
  );
  const openmed_pii = Boolean(
    managed?.resolveOpenMed() ||
    (findPythonBinary(dir) &&
      existsSync(join(dir, "pii_sidecar.py")) &&
      existsSync(join(dir, "models", "openmed-pii-pt", "model.safetensors"))),
  );
  const ocr = Boolean(
    managed?.resolveOcr() ||
    options.resolveOcr?.() ||
    [
      options.ocrPython ?? join(dir, "ocr-venv", python),
      join(dir, "ocr_sidecar.py"),
      join(dir, "models", "ocr-por", "por.traineddata"),
    ].every(existsSync),
  );
  return { nemotronAsr, nemotronDiar, d1_2b, openmed_pii, ocr };
}

function resolveLocalProviderItem(
  id: AiServiceStatusItem["id"],
  label: string,
  provider: { baseUrl: string; model: string },
  probes: ReadonlyMap<string, EndpointProbe>,
  managedOnDemand: boolean,
): AiServiceStatusItem {
  const probe = probes.get(provider.baseUrl);
  const host = shortEndpoint(provider.baseUrl);
  if (probe?.reachable) {
    if (probe.detail)
      return {
        id,
        label,
        state: "configured",
        providerLabel: provider.model,
        detail: probe.detail,
      };
    const modelListed = probe.models.some(
      (entry) => entry.toLowerCase() === provider.model.toLowerCase(),
    );
    return {
      id,
      label,
      state: modelListed ? "connected" : "disconnected",
      providerLabel: provider.model,
      detail: modelListed ? host : `Modelo ausente em ${host}`,
    };
  }
  if (managedOnDemand) {
    return {
      id,
      label,
      state: "connected",
      providerLabel: provider.model,
      detail: "Sob demanda (Strata local)",
    };
  }
  return {
    id,
    label,
    state: "disconnected",
    providerLabel: provider.model,
    detail: `Offline (${host})`,
  };
}

function resolveCloudZdrItem(
  id: AiServiceStatusItem["id"],
  label: string,
  provider: { providerId: string; model: string },
): AiServiceStatusItem {
  return {
    id,
    label,
    state: "configured",
    providerLabel: provider.model,
    detail: `Cloud ZDR · ${provider.providerId}`,
  };
}

export async function inspectAiServicesStatus(
  config: ClinicianAiSettings,
  options: LocalAiRuntimeOptions,
  signal: AbortSignal,
): Promise<AiServicesStatus> {
  const files = inspectLocalInstallations(options);
  const localUrls = new Set<string>();
  for (const provider of [
    config.scribe,
    config.stt,
    config.score_router,
    config.score_extractor,
    config.rx_selector,
    config.deidentifier,
  ]) {
    if (provider?.kind === "local" && !options.managedResources?.isManagedAssistant(provider))
      localUrls.add(provider.baseUrl);
  }
  const probeEntries = await Promise.all(
    [...localUrls].map(async (url) => [url, await probeLocalEndpoint(url, signal)] as const),
  );
  const probes = new Map(probeEntries);

  const scribe: AiServiceStatusItem = !config.scribe
    ? {
        id: "scribe",
        label: "Assistente e rascunho",
        state: "unconfigured",
        providerLabel: "Sem provedor",
        detail: "Assistente e anamnese",
      }
    : config.scribe.kind === "local"
      ? resolveLocalProviderItem(
          "scribe",
          "Assistente e rascunho",
          config.scribe,
          probes,
          options.managedResources?.isManagedAssistant(config.scribe) ?? false,
        )
      : resolveCloudZdrItem("scribe", "Assistente e rascunho", config.scribe);

  const stt: AiServiceStatusItem = !config.stt
    ? {
        id: "stt",
        label: "Transcrição de áudio",
        state: "unconfigured",
        providerLabel: "Sem provedor",
      }
    : config.stt.kind === "nemotron"
      ? {
          id: "stt",
          label: "Transcrição de áudio",
          state: files.nemotronAsr ? "connected" : "disconnected",
          providerLabel: "NVIDIA Nemotron ASR",
          detail: files.nemotronAsr
            ? "Arquivos locais encontrados · CPU ou GPU"
            : "Arquivos não instalados",
        }
      : resolveLocalProviderItem("stt", "Transcrição de áudio", config.stt, probes, false);

  const diarization: AiServiceStatusItem = !config.stt
    ? {
        id: "diarization",
        label: "Separação de vozes",
        state: "unconfigured",
        providerLabel: "Sem provedor",
        detail: "Depende da transcrição",
      }
    : config.stt.kind === "nemotron"
      ? {
          id: "diarization",
          label: "Separação de vozes",
          state: files.nemotronDiar ? "connected" : "disconnected",
          providerLabel: "Nemotron-3-Diarization",
          detail: files.nemotronDiar ? "Até 4 vozes (GPU local)" : "Modelo não instalado",
        }
      : {
          id: "diarization",
          label: "Separação de vozes",
          state: probes.get(config.stt.baseUrl)?.reachable ? "configured" : "disconnected",
          providerLabel: "Servidor STT local",
          detail: probes.get(config.stt.baseUrl)?.reachable
            ? `${shortEndpoint(config.stt.baseUrl)}/diarization`
            : `Offline (${shortEndpoint(config.stt.baseUrl)})`,
        };

  const scoreRouter: AiServiceStatusItem = !config.score_router
    ? {
        id: "score_router",
        label: "Seleção de escores",
        state: "unconfigured",
        providerLabel: "Sem provedor",
      }
    : config.score_router.kind === "d1_2b"
      ? {
          id: "score_router",
          label: "Seleção de escores",
          state: files.d1_2b ? "connected" : "disconnected",
          providerLabel: "Liquid d1-2B Q8_0",
          detail: files.d1_2b ? "Modelo de decisão disponível" : "Arquivos não instalados",
        }
      : config.score_router.kind === "local"
        ? resolveLocalProviderItem(
            "score_router",
            "Seleção de escores",
            config.score_router,
            probes,
            false,
          )
        : resolveCloudZdrItem("score_router", "Seleção de escores", config.score_router);

  const scoreExtractor: AiServiceStatusItem = config.score_extractor
    ? config.score_extractor.kind === "local"
      ? resolveLocalProviderItem(
          "score_extractor",
          "Extração de escores",
          config.score_extractor,
          probes,
          options.managedResources?.isManagedAssistant(config.score_extractor) ?? false,
        )
      : resolveCloudZdrItem("score_extractor", "Extração de escores", config.score_extractor)
    : config.score_router && config.score_router.kind !== "d1_2b"
      ? {
          id: "score_extractor",
          label: "Extração de escores",
          state: scoreRouter.state,
          providerLabel: scoreRouter.providerLabel,
          detail: "Usa o modelo de seleção",
        }
      : config.scribe
        ? {
            id: "score_extractor",
            label: "Extração de escores",
            state: scribe.state,
            providerLabel: scribe.providerLabel,
            detail: "Usa o modelo de rascunho",
          }
        : {
            id: "score_extractor",
            label: "Extração de escores",
            state: "unconfigured",
            providerLabel: "Opcional",
            detail: "Reutiliza o Scribe",
          };

  const rxSelector: AiServiceStatusItem = !config.rx_selector
    ? {
        id: "rx_selector",
        label: "Seleção de prescrições",
        state: "unconfigured",
        providerLabel: "Sem provedor",
      }
    : config.rx_selector.kind === "d1_2b"
      ? {
          id: "rx_selector",
          label: "Seleção de prescrições",
          state: files.d1_2b ? "connected" : "disconnected",
          providerLabel: "Liquid d1-2B Q8_0",
          detail: files.d1_2b ? "Modelo de decisão disponível" : "Arquivos não instalados",
        }
      : config.rx_selector.kind === "local"
        ? resolveLocalProviderItem(
            "rx_selector",
            "Seleção de prescrições",
            config.rx_selector,
            probes,
            options.managedResources?.isManagedAssistant(config.rx_selector) ?? false,
          )
        : resolveCloudZdrItem("rx_selector", "Seleção de prescrições", config.rx_selector);

  const deidentifier: AiServiceStatusItem = !config.deidentifier
    ? {
        id: "deidentifier",
        label: "Pseudonimização local",
        state: "unconfigured",
        providerLabel: "Sem provedor",
        detail: "Necessário para Cloud ZDR",
      }
    : config.deidentifier.kind === "openmed_pii"
      ? {
          id: "deidentifier",
          label: "Pseudonimização local",
          state: files.openmed_pii ? "connected" : "disconnected",
          providerLabel: "OpenMed PII 568M",
          detail: files.openmed_pii
            ? "Arquivos locais encontrados · CPU ou GPU"
            : "Arquivos não instalados",
        }
      : config.deidentifier.kind === "local"
        ? resolveLocalProviderItem(
            "deidentifier",
            "Pseudonimização local",
            config.deidentifier,
            probes,
            false,
          )
        : resolveCloudZdrItem("deidentifier", "Pseudonimização local", config.deidentifier);

  const ocr: AiServiceStatusItem = {
    id: "ocr",
    label: "OCR de laudos",
    state: files.ocr ? "connected" : "unconfigured",
    providerLabel: "Tesseract + PDFium",
    detail: files.ocr ? "Instalado localmente" : "Não instalado",
  };

  return {
    checkedAt: new Date().toISOString(),
    services: [
      scribe,
      stt,
      diarization,
      scoreRouter,
      scoreExtractor,
      rxSelector,
      deidentifier,
      ocr,
    ],
  };
}

async function inspectModels(
  baseUrl: string,
  signal: AbortSignal,
): Promise<AiSetupStatus["localText"]> {
  try {
    const response = await fetch(baseUrl + "/models", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
      redirect: "error",
      proxy: false,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { kind: "offline" };
    }
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || !("data" in data) || !Array.isArray(data.data))
      return { kind: "offline" };
    const models = [
      ...new Set(
        data.data
          .slice(0, 40)
          .flatMap((entry: unknown) =>
            entry &&
            typeof entry === "object" &&
            "id" in entry &&
            typeof entry.id === "string" &&
            entry.id.trim() &&
            entry.id.length <= 200
              ? [entry.id]
              : [],
          ),
      ),
    ];
    return models.length ? { kind: "ready", baseUrl, models } : { kind: "no_model", baseUrl };
  } catch {
    return { kind: "offline" };
  }
}

export async function inspectAiSetup(
  options: LocalAiRuntimeOptions,
  signal: AbortSignal,
): Promise<AiSetupStatus> {
  const dir = options.localAiDirectory ?? defaultLocalAiDirectory();
  const python =
    process.platform === "win32" ? join("Scripts", "python.exe") : join("bin", "python");
  const managedFiles = inspectLocalInstallations(options);
  const nemotron = options.nemotronDirectory;
  const found = await Promise.all(developmentEndpoints.map((url) => inspectModels(url, signal)));
  return {
    localText: found.find(
      (item) => item.kind === "ready" && item.models.some((id) => /inkling.*sq-10/iu.test(id)),
    ) ??
      found.find((item) => item.kind === "ready") ??
      found.find((item) => item.kind === "no_model") ?? { kind: "offline" },
    files: {
      nemotron: Boolean(
        (managedFiles.nemotronAsr && managedFiles.nemotronDiar) ||
        (nemotron && hasNemotronModels(nemotron) && existsSync(join(nemotron, "venv", python))),
      ),
      d1_2b: Boolean(
        managedFiles.d1_2b ||
        (existsSync(join(dir, "models", "d1-2b", "d1-2B-Q8_0.gguf")) &&
          findLlamaServerBinary(dir, options.llamaServerBinary)),
      ),
      openmed_pii: Boolean(
        managedFiles.openmed_pii ||
        (findPythonBinary(dir) &&
          existsSync(join(dir, "pii_sidecar.py")) &&
          existsSync(join(dir, "models", "openmed-pii-pt", "model.safetensors"))),
      ),
      ocr:
        managedFiles.ocr ||
        [
          options.ocrPython ?? join(dir, "ocr-venv", python),
          join(dir, "ocr_sidecar.py"),
          join(dir, "models", "ocr-por", "por.traineddata"),
        ].every(existsSync),
    },
  };
}
