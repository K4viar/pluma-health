import {
  AiRole,
  aiRoleLabels,
  type AiProviderConfig,
  type ClinicianAiSettings,
  type DecisionModelProvider,
  type DeidentifierProvider,
  type LocalProvider,
  type NemotronProvider,
  type OpenMedPiiProvider,
  type PublicClinicianAiSettings,
  type RouterProvider,
  type SttProvider,
} from "@pluma/contracts/ai/provider-config";

export type ProviderForm =
  | { kind: "disabled" }
  | NemotronProvider
  | OpenMedPiiProvider
  | DecisionModelProvider
  | {
      kind: "local";
      baseUrl: string;
      model: string;
      apiKey: string;
      hasApiKey: boolean;
      removeKey: boolean;
      calculatorTools?: "native" | "structured" | undefined;
    }
  | {
      kind: "cloud_zdr";
      baseUrl: string;
      model: string;
      providerId: string;
      apiKeyRef: string;
      zdrAllowlistId: string;
      requireDeidentification: boolean;
    };

export function emptyProvider(kind: ProviderForm["kind"]): ProviderForm {
  switch (kind) {
    case "local":
      return { kind, baseUrl: "", model: "", apiKey: "", hasApiKey: false, removeKey: false };
    case "cloud_zdr":
      return {
        kind,
        baseUrl: "",
        model: "",
        providerId: "",
        apiKeyRef: "",
        zdrAllowlistId: "",
        requireDeidentification: true,
      };
    case "nemotron":
    case "openmed_pii":
    case "d1_2b":
    case "disabled":
      return { kind };
  }
  throw new Error("Provedor de IA desconhecido.");
}

export function providerForm(
  provider: (typeof PublicClinicianAiSettings.Type)[AiRole],
): ProviderForm {
  switch (provider?.kind) {
    case "local":
      return { ...provider, apiKey: "", removeKey: false };
    case "cloud_zdr":
      return { ...provider, apiKeyRef: "" };
    case "nemotron":
    case "openmed_pii":
    case "d1_2b":
      return provider;
    default:
      return { kind: "disabled" };
  }
}

export function personalAiSettings(
  saved: typeof PublicClinicianAiSettings.Type,
  edits: Partial<Record<AiRole, ProviderForm>>,
) {
  const form: Partial<Record<AiRole, ProviderForm>> = {};
  for (const role of AiRole.literals) {
    if (!saved.managedRoles?.includes(role)) form[role] = edits[role] ?? providerForm(saved[role]);
  }
  return validateAiSettings(form);
}

export function validateAiSettings(
  form: Partial<Record<AiRole, ProviderForm>>,
): ClinicianAiSettings {
  let stt: SttProvider | undefined;
  let deidentifier: DeidentifierProvider | undefined;
  let scribe: AiProviderConfig | undefined;
  let score_router: RouterProvider | undefined;
  let score_extractor: AiProviderConfig | undefined;
  let rx_selector: RouterProvider | undefined;

  for (const role of AiRole.literals) {
    const provider = form[role];
    if (!provider || provider.kind === "disabled") continue;
    const invalid = (message: string) => new Error(`${aiRoleLabels[role]}. ${message}`);
    const { kind } = provider;
    if (role === "score_router" && kind !== "d1_2b")
      throw invalid("Selecione o modelo de decisão local d1-2B ou desative a seleção automática.");
    if (kind === "nemotron") {
      if (role !== "stt") throw invalid("O NVIDIA Nemotron é um provedor de transcrição.");
      stt = provider;
      continue;
    }
    if (kind === "openmed_pii") {
      if (role !== "deidentifier")
        throw invalid("O OpenMed PII é um provedor exclusivo de desidentificação local.");
      deidentifier = provider;
      continue;
    }
    if (kind === "d1_2b") {
      if (role !== "score_router" && role !== "rx_selector")
        throw invalid("O modelo de decisão d1-2B é suportado na seleção de escores e prescrições.");
      if (role === "score_router") score_router = provider;
      else rx_selector = provider;
      continue;
    }
    if (kind === "cloud_zdr" && role === "deidentifier")
      throw new Error("A desidentificação exige um provedor local.");
    const baseUrl = provider.baseUrl.trim();
    const model = provider.model.trim();
    const url = URL.parse(baseUrl);
    if (!model) throw invalid("Informe o modelo.");
    if (!url || url.username || url.password || url.search || url.hash)
      throw invalid("Informe uma URL sem credenciais, parâmetros ou fragmento.");
    if (kind === "local") {
      if (
        !["http:", "https:"].includes(url.protocol) ||
        !/^(?:localhost|127\.0\.0\.1|\[::1\])$/u.test(url.hostname)
      )
        throw invalid("Informe um endereço local do servidor da clínica.");
      const apiKey = provider.removeKey ? "" : provider.apiKey.trim();
      if (provider.hasApiKey && !apiKey && !provider.removeKey)
        throw invalid("Informe novamente a chave local ou confirme sua remoção.");
      const local = {
        kind,
        baseUrl,
        model,
        ...(apiKey && { apiKey }),
        ...(provider.calculatorTools && { calculatorTools: provider.calculatorTools }),
      } satisfies LocalProvider;
      if (role === "stt") stt = local;
      else if (role === "deidentifier") deidentifier = local;
      else if (role === "scribe") scribe = local;
      else if (role === "score_extractor") score_extractor = local;
      else rx_selector = local;
      continue;
    }
    if (role === "stt") throw invalid("A transcrição exige um provedor local.");
    if (url.protocol !== "https:") throw invalid("Use uma URL HTTPS para Cloud ZDR.");
    const providerId = provider.providerId.trim();
    const apiKeyRef = provider.apiKeyRef.trim();
    const zdrAllowlistId = provider.zdrAllowlistId.trim();
    if (!providerId || !apiKeyRef || !zdrAllowlistId)
      throw invalid(
        "Informe o identificador do provedor, a referência da chave e o identificador da lista autorizada.",
      );
    const cloud = {
      kind,
      baseUrl,
      model,
      providerId,
      apiKeyRef,
      zdrAllowlistId,
      requireDeidentification: provider.requireDeidentification,
    } as const;
    if (role === "scribe") scribe = cloud;
    else if (role === "score_extractor") score_extractor = cloud;
    else rx_selector = cloud;
  }

  const usesCloud = [scribe, score_router, score_extractor, rx_selector].some(
    (provider) => provider?.kind === "cloud_zdr" && provider.requireDeidentification,
  );
  if (usesCloud && !deidentifier)
    throw new Error("Cloud ZDR exige um modelo local de desidentificação configurado.");

  return {
    ...(stt && { stt }),
    ...(deidentifier && { deidentifier }),
    ...(scribe && { scribe }),
    ...(score_router && { score_router }),
    ...(score_extractor && { score_extractor }),
    ...(rx_selector && { rx_selector }),
  };
}
