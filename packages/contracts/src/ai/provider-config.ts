import { Struct, Schema } from "effect";
import { NonEmptyString, UrlString } from "../schema";

export const AiRole = Schema.Literals([
  "stt",
  "deidentifier",
  "scribe",
  "score_router",
  "score_extractor",
  "rx_selector",
]);
export type AiRole = Schema.Schema.Type<typeof AiRole>;

export const aiRoleLabels = {
  stt: "Transcrição de áudio",
  deidentifier: "Pseudonimização local (quando necessária)",
  scribe: "Rascunho Scribe (anamnese)",
  score_router: "Seleção de escores",
  score_extractor: "Extração de campos de escores",
  rx_selector: "Seleção de prescrições",
} satisfies Record<AiRole, string>;

export const AiSetupStatus = Schema.Struct({
  localText: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("offline") }),
    Schema.Struct({ kind: Schema.Literal("no_model"), baseUrl: UrlString }),
    Schema.Struct({
      kind: Schema.Literal("ready"),
      baseUrl: UrlString,
      models: Schema.Array(NonEmptyString),
    }),
  ]),
  files: Schema.Struct({
    nemotron: Schema.Boolean,
    d1_2b: Schema.Boolean,
    openmed_pii: Schema.Boolean,
    ocr: Schema.Boolean,
  }),
});
export type AiSetupStatus = Schema.Schema.Type<typeof AiSetupStatus>;

export const LocalProvider = Schema.Struct({
  kind: Schema.Literal("local"),
  baseUrl: UrlString,
  model: NonEmptyString,
  apiKey: Schema.optional(NonEmptyString),
  calculatorTools: Schema.optional(Schema.Literals(["native", "structured"])),
});
export type LocalProvider = Schema.Schema.Type<typeof LocalProvider>;

export const NemotronProvider = Schema.Struct({ kind: Schema.Literal("nemotron") });
export type NemotronProvider = Schema.Schema.Type<typeof NemotronProvider>;

export const OpenMedPiiProvider = Schema.Struct({ kind: Schema.Literal("openmed_pii") });
export type OpenMedPiiProvider = Schema.Schema.Type<typeof OpenMedPiiProvider>;

export const DecisionModelProvider = Schema.Struct({ kind: Schema.Literal("d1_2b") });
export type DecisionModelProvider = Schema.Schema.Type<typeof DecisionModelProvider>;

export const SttProvider = Schema.Union([LocalProvider, NemotronProvider]);
export type SttProvider = Schema.Schema.Type<typeof SttProvider>;

export const CloudZdrProvider = Schema.Struct({
  kind: Schema.Literal("cloud_zdr"),
  providerId: NonEmptyString,
  baseUrl: UrlString,
  model: NonEmptyString,
  apiKeyRef: NonEmptyString,
  requireDeidentification: Schema.Boolean,
  zdrAllowlistId: NonEmptyString,
});
export type CloudZdrProvider = Schema.Schema.Type<typeof CloudZdrProvider>;

export const AiProviderConfig = Schema.Union([LocalProvider, CloudZdrProvider]);
export type AiProviderConfig = Schema.Schema.Type<typeof AiProviderConfig>;

export const DeidentifierProvider = Schema.Union([
  LocalProvider,
  CloudZdrProvider,
  OpenMedPiiProvider,
]);
export type DeidentifierProvider = Schema.Schema.Type<typeof DeidentifierProvider>;

export const RouterProvider = Schema.Union([
  LocalProvider,
  CloudZdrProvider,
  DecisionModelProvider,
]);
export type RouterProvider = Schema.Schema.Type<typeof RouterProvider>;

export const AiRoleRegistryConfig = Schema.Struct({
  stt: SttProvider,
  deidentifier: Schema.optionalKey(DeidentifierProvider),
  scribe: AiProviderConfig,
  score_router: RouterProvider,
  score_extractor: Schema.optionalKey(AiProviderConfig),
  rx_selector: RouterProvider,
});
export type AiRoleRegistryConfig = Schema.Schema.Type<typeof AiRoleRegistryConfig>;

/** Personal discovery policy; manual calculator execution is independent. */
export const CalculatorDiscoveryPreferences = Schema.Struct({
  enabled: Schema.Boolean,
  excludedIds: Schema.Array(NonEmptyString).check(Schema.isMaxLength(500)),
});
export type CalculatorDiscoveryPreferences = typeof CalculatorDiscoveryPreferences.Type;
export const CalculatorDiscoveryChange = Schema.Union([
  Schema.Struct({ enabled: Schema.Boolean }),
  Schema.Struct({ calculatorId: NonEmptyString, enabled: Schema.Boolean }),
]);
export const defaultCalculatorDiscovery: CalculatorDiscoveryPreferences = {
  enabled: true,
  excludedIds: [],
};

export const ClinicianAiSettings = Schema.Struct({
  stt: Schema.optionalKey(SttProvider),
  deidentifier: Schema.optionalKey(DeidentifierProvider),
  scribe: Schema.optionalKey(AiProviderConfig),
  score_router: Schema.optionalKey(RouterProvider),
  score_extractor: Schema.optionalKey(AiProviderConfig),
  rx_selector: Schema.optionalKey(RouterProvider),
});
export type ClinicianAiSettings = Schema.Schema.Type<typeof ClinicianAiSettings>;
// Credentials and per-physician discovery policy share a vault record, but
// provider settings PUTs cannot replace the policy.
export const StoredClinicianAiSettings = ClinicianAiSettings.pipe(
  Schema.fieldsAssign({
    calculatorDiscovery: Schema.optionalKey(CalculatorDiscoveryPreferences),
  }),
);
const PublicLocalProvider = LocalProvider.mapFields(Struct.omit(["apiKey"])).pipe(
  Schema.fieldsAssign(Schema.Struct({ hasApiKey: Schema.Boolean }).fields),
);
const PublicProvider = Schema.Union([
  PublicLocalProvider,
  CloudZdrProvider.mapFields(Struct.omit(["apiKeyRef"])),
]);
const PublicRouterProvider = Schema.Union([PublicProvider, DecisionModelProvider]);
export const PublicClinicianAiSettings = Schema.Struct({
  managedRoles: Schema.optionalKey(Schema.Array(AiRole)),
  stt: Schema.optionalKey(Schema.Union([PublicLocalProvider, NemotronProvider])),
  deidentifier: Schema.optionalKey(Schema.Union([PublicProvider, OpenMedPiiProvider])),
  scribe: Schema.optionalKey(PublicProvider),
  score_router: Schema.optionalKey(PublicRouterProvider),
  score_extractor: Schema.optionalKey(PublicProvider),
  rx_selector: Schema.optionalKey(PublicRouterProvider),
});

export const AiServiceStatusId = Schema.Literals([
  "scribe",
  "stt",
  "diarization",
  "score_router",
  "score_extractor",
  "rx_selector",
  "deidentifier",
  "ocr",
]);
export type AiServiceStatusId = Schema.Schema.Type<typeof AiServiceStatusId>;

export const AiServiceConnectionState = Schema.Literals([
  "connected",
  "configured",
  "disconnected",
  "unconfigured",
]);
export type AiServiceConnectionState = Schema.Schema.Type<typeof AiServiceConnectionState>;

export const AiServiceStatusItem = Schema.Struct({
  id: AiServiceStatusId,
  label: NonEmptyString,
  state: AiServiceConnectionState,
  providerLabel: NonEmptyString,
  detail: Schema.optional(NonEmptyString),
});
export type AiServiceStatusItem = Schema.Schema.Type<typeof AiServiceStatusItem>;

export const AiServicesStatus = Schema.Struct({
  checkedAt: NonEmptyString,
  services: Schema.Array(AiServiceStatusItem),
});
export type AiServicesStatus = Schema.Schema.Type<typeof AiServicesStatus>;
