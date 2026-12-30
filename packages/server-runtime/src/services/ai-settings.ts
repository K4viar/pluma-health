import {
  makeModelRegistry,
  makeLocalPrefixCapabilityCache,
  localEndpoint,
  type ModelDispatchGuard,
  ModelRegistry,
  makePrefixAdmission,
  type ModelRegistryOptions,
  type DecisionModel,
} from "@pluma/ai-pipeline";
import {
  AiRole,
  defaultCalculatorDiscovery,
  type CalculatorDiscoveryPreferences,
  type CalculatorDiscoveryChange,
  type AiServicesStatus,
  type AiSetupStatus,
  type ClinicianAiSettings,
  type LocalProvider,
  type PublicClinicianAiSettings,
} from "@pluma/contracts/ai/provider-config";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { ZdrPolicyViolationError } from "@pluma/contracts/primitives/errors";
import { calculatorRegistry } from "@pluma/medcalc-core";
import { AppError } from "@pluma/shared/errors";
import { Context, Effect, Layer } from "effect";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  NativeClinicalService,
  ClinicalRequestSession,
  type NativeClinicalRepository,
} from "./native-clinical";
import { EventBusService } from "../events/event-bus";
import { requireUnconflicted } from "../native-clinical/care-plan";
import type { ClinicalContext } from "../native-clinical/context";
import { stableId, vaultAccessId } from "./encounter-identity";
import { isDeepStrictEqual } from "node:util";
import { makePromptCacheAffinity, type PromptCacheScope } from "./prompt-cache-affinity";
import { readLocalAuthState } from "../auth/local-auth";
import { GpuScheduler } from "./gpu-scheduler";
import { inklingProfile } from "./local-resources/inkling-profile";
import { inspectAiServicesStatus, inspectAiSetup } from "./ai-setup";
import {
  defaultLocalAiDirectory,
  findPythonBinary,
  makeD1DecisionBackend,
  makeHeavyLlmWrapper,
  makeOpenMedPiiBackend,
  type LocalAiRuntimeOptions,
} from "./local-ai-backends";

const settingsRecord = (context: ClinicalContext) =>
  context.find("aiSettings", stableId("ai-settings", context.actor.id));

export function aiSettings(
  context: ClinicalContext,
  record = settingsRecord(context),
): ClinicianAiSettings {
  const { vault } = context;
  if (!record) return {};
  requireUnconflicted(context, record.streamId);
  const keyId = stableId("ai-provider-keys", vault.deviceId, context.actor.id);
  const saved = readLocalAuthState(vault).state.aiProviderKeys?.[keyId];
  const { calculatorDiscovery: _discovery, ...settings } = record.entity;
  for (const role of AiRole.literals) {
    const provider = settings[role];
    if (provider?.kind !== "local") continue;
    const { apiKey: legacyKey, ...local } = provider;
    const credential = saved?.[role];
    const key =
      credential?.baseUrl === local.baseUrl
        ? credential.key
        : legacyKey && vault.factDeviceId(record.revision.factId) === vault.deviceId
          ? legacyKey
          : undefined;
    settings[role] = key ? { ...local, apiKey: key } : local;
  }
  return settings;
}

export function calculatorDiscovery(context: ClinicalContext): CalculatorDiscoveryPreferences {
  return (
    context.find("aiSettings", stableId("ai-settings", context.actor.id))?.entity
      .calculatorDiscovery ?? defaultCalculatorDiscovery
  );
}
function changeCalculatorDiscovery(
  context: ClinicalContext,
  change: typeof CalculatorDiscoveryChange.Type,
) {
  const id = stableId("ai-settings", context.actor.id);
  const previous = context.find("aiSettings", id)?.entity ?? {};
  const current = previous.calculatorDiscovery ?? defaultCalculatorDiscovery;
  let next: CalculatorDiscoveryPreferences;
  if ("calculatorId" in change) {
    if (!calculatorRegistry.some((entry) => entry.id === change.calculatorId))
      throw new AppError("Calculadora não encontrada.", 400);
    const excluded = new Set(current.excludedIds);
    if (change.enabled) excluded.delete(change.calculatorId);
    else excluded.add(change.calculatorId);
    next = { ...current, excludedIds: [...excluded].toSorted() };
  } else next = { ...current, enabled: change.enabled };
  // Use the same credential-safe save path as provider configuration. In
  // particular, never republish a legacy credential imported from another device.
  saveSettings(context, aiSettings(context), next, change);
  return next;
}

function saveSettings(
  context: ClinicalContext,
  input: ClinicianAiSettings,
  discovery = calculatorDiscovery(context),
  discoveryChange?: typeof CalculatorDiscoveryChange.Type,
) {
  const { vault, actor } = context;
  const keyId = stableId("ai-provider-keys", vault.deviceId, actor.id);
  const settings = { ...input };
  const keys: Record<string, { baseUrl: string; key: string }> = {};
  for (const role of AiRole.literals) {
    const provider = input[role];
    if (provider?.kind !== "local" || !provider.apiKey) continue;
    const { apiKey, ...local } = provider;
    keys[role] = { baseUrl: local.baseUrl, key: apiKey };
    settings[role] = local;
  }
  vault.transaction(() => {
    const { state, revision } = readLocalAuthState(vault);
    const aiProviderKeys = { ...state.aiProviderKeys };
    if (Object.keys(keys).length || keyId in aiProviderKeys) {
      if (Object.keys(keys).length) aiProviderKeys[keyId] = keys;
      else delete aiProviderKeys[keyId];
      vault.replaceSystemState(revision, { ...state, aiProviderKeys });
    }
    context.save(
      "aiSettings",
      stableId("ai-settings", actor.id),
      { ...settings, calculatorDiscovery: discovery },
      discoveryChange ?? { roles: Object.keys(settings) },
      {
        reason: discoveryChange
          ? "Preferências de descoberta de calculadoras atualizadas"
          : "Provedores de IA atualizados",
      },
    );
  });
}

const publicLocal = ({ apiKey, ...provider }: LocalProvider) => ({
  ...provider,
  hasApiKey: apiKey !== undefined,
});

export function publicSettings(config: ClinicianAiSettings): typeof PublicClinicianAiSettings.Type {
  const result: {
    -readonly [
      K in keyof typeof PublicClinicianAiSettings.Type
    ]?: (typeof PublicClinicianAiSettings.Type)[K];
  } = {};
  if (config.stt) {
    result.stt = config.stt.kind === "local" ? publicLocal(config.stt) : config.stt;
  }
  if (config.deidentifier) {
    result.deidentifier =
      config.deidentifier.kind === "local"
        ? publicLocal(config.deidentifier)
        : config.deidentifier.kind === "openmed_pii"
          ? config.deidentifier
          : (({ apiKeyRef: _, ...rest }) => rest)(config.deidentifier);
  }
  if (config.scribe) {
    result.scribe =
      config.scribe.kind === "local"
        ? publicLocal(config.scribe)
        : (({ apiKeyRef: _, ...rest }) => rest)(config.scribe);
  }
  if (config.score_router) {
    result.score_router =
      config.score_router.kind === "local"
        ? publicLocal(config.score_router)
        : config.score_router.kind === "d1_2b"
          ? config.score_router
          : (({ apiKeyRef: _, ...rest }) => rest)(config.score_router);
  }
  if (config.score_extractor) {
    result.score_extractor =
      config.score_extractor.kind === "local"
        ? publicLocal(config.score_extractor)
        : (({ apiKeyRef: _, ...rest }) => rest)(config.score_extractor);
  }
  if (config.rx_selector) {
    result.rx_selector =
      config.rx_selector.kind === "local"
        ? publicLocal(config.rx_selector)
        : config.rx_selector.kind === "d1_2b"
          ? config.rx_selector
          : (({ apiKeyRef: _, ...rest }) => rest)(config.rx_selector);
  }
  return result;
}

export type PublicAiSettings = ReturnType<typeof publicSettings>;

function effectiveSettings(
  personal: ClinicianAiSettings,
  managed: ClinicianAiSettings,
): PublicAiSettings {
  const managedRoles = AiRole.literals.filter((role) => managed[role] !== undefined);
  const settings = publicSettings({ ...personal, ...managed });
  if (!managedRoles.length) return settings;
  const publicManaged = Object.fromEntries(
    managedRoles.map((role) => {
      const provider = settings[role];
      return [role, provider?.kind === "local" ? { ...provider, hasApiKey: false } : provider];
    }),
  );
  return { ...settings, ...publicManaged, managedRoles };
}
// A request-local override supplied only by the authenticated foreground broker.
export const DeviceModelOverrides = Context.Reference<{
  decision?: DecisionModel;
}>("@pluma/DeviceModelOverrides", { defaultValue: () => ({}) });

const ActiveModelRegistry = Context.Reference<
  Context.Service.Shape<typeof ModelRegistry> | undefined
>("@pluma/ActiveModelRegistry", { defaultValue: () => undefined });

export class AiSettingsService extends Context.Service<
  AiSettingsService,
  {
    readonly get: (actor: NativeActor) => Effect.Effect<PublicAiSettings, unknown>;
    readonly getCalculatorDiscovery: (
      actor: NativeActor,
    ) => Effect.Effect<CalculatorDiscoveryPreferences, unknown>;
    readonly changeCalculatorDiscovery: (
      actor: NativeActor,
      change: typeof CalculatorDiscoveryChange.Type,
    ) => Effect.Effect<CalculatorDiscoveryPreferences, unknown>;
    readonly setup: () => Effect.Effect<AiSetupStatus>;
    readonly servicesStatus: (actor: NativeActor) => Effect.Effect<AiServicesStatus, unknown>;
    readonly put: (
      actor: NativeActor,
      input: ClinicianAiSettings,
    ) => Effect.Effect<PublicAiSettings, unknown>;
    readonly proposalRoles: (config: ClinicianAiSettings) => {
      readonly scribe: boolean;
      readonly score: boolean;
      readonly rx: boolean;
    };
    readonly withSettings: <A, E, R>(
      config: ClinicianAiSettings,
      program: Effect.Effect<A, E, R>,
      cacheScope: PromptCacheScope | undefined,
      authority: DispatchAuthority,
    ) => Effect.Effect<A, E | ZdrPolicyViolationError | AppError, R>;
  }
>()("@pluma/AiSettingsService") {}

export { localEndpoint } from "@pluma/ai-pipeline";

type DispatchAuthority = {
  readonly actor: NativeActor;
  readonly vaultId: string;
  readonly sessionId?: string;
  readonly verify?: (repo: NativeClinicalRepository) => void;
  readonly scribeText?: "local-or-pseudonymized";
  /** Give an SSE writer the same private policy check, including after the turn commits. */
  readonly onRoute?: (check: (repo: NativeClinicalRepository) => void) => void;
};

export function makeAiSettingsLayer(
  options: ModelRegistryOptions = {},
  localAiOptions?: LocalAiRuntimeOptions,
) {
  return Layer.effectContext(
    Effect.gen(function* () {
      const clinical = yield* NativeClinicalService;
      const events = yield* EventBusService;
      const scheduler = yield* Effect.serviceOption(GpuScheduler);
      let openMedPiiDetector = options.openMedPiiDetector;
      let d1DecisionModel = options.d1DecisionModel;
      let wrapLocalModel = options.wrapLocalModel;

      if (scheduler._tag === "Some") {
        const gpu = scheduler.value;
        if (!openMedPiiDetector) {
          openMedPiiDetector = yield* makeOpenMedPiiBackend(localAiOptions ?? {}, gpu);
        }
        if (!d1DecisionModel) {
          d1DecisionModel = yield* makeD1DecisionBackend(localAiOptions ?? {}, gpu);
        }
        if (!wrapLocalModel) {
          const wrapHeavy = makeHeavyLlmWrapper(gpu, {
            ...(localAiOptions?.idleUnloadMs !== undefined && {
              idleUnloadMs: localAiOptions.idleUnloadMs,
            }),
          });
          wrapLocalModel = (role, model, config) =>
            role === "deidentifier"
              ? model
              : wrapHeavy(
                  config,
                  localAiOptions?.managedResources?.connectModel(config, model) ?? model,
                );
        }
      }

      const resolvedOptions: ModelRegistryOptions = {
        ...options,
        ...(openMedPiiDetector && { openMedPiiDetector }),
        // With a scheduler, makeD1DecisionBackend already resolves the
        // managed installation and stays resident for 60 s idle. The
        // ephemeral spawn-per-decide model is only the no-scheduler fallback.
        ...(d1DecisionModel
          ? { d1DecisionModel }
          : localAiOptions?.managedResources
            ? { d1DecisionModel: localAiOptions.managedResources.decisionModel(undefined) }
            : {}),
        ...(wrapLocalModel && { wrapLocalModel }),
      };

      const affinity = makePromptCacheAffinity();
      const localPrefixCapabilityCache = makeLocalPrefixCapabilityCache();
      const admission =
        process.env.PLUMA_INKLING_AFFINITY_QUEUE === "1" && localAiOptions?.managedResources
          ? makePrefixAdmission({
              concurrency: inklingProfile(process.env).parallel,
              maxPending: 16,
              maxWaitMs: 90_000,
            })
          : undefined;
      if (admission) yield* Effect.addFinalizer(() => Effect.sync(() => admission.close()));
      const make = (
        input: ClinicianAiSettings,
        cacheScope?: PromptCacheScope,
        overrides?: typeof DeviceModelOverrides.Service,
        beforeDispatch?: ModelDispatchGuard,
      ) => {
        for (const role of AiRole.literals) {
          const provider = input[role];
          if (provider?.kind === "local") localEndpoint(provider.baseUrl);
          if (
            role === "deidentifier" &&
            (provider as { kind?: string } | undefined)?.kind === "cloud_zdr"
          )
            throw new ZdrPolicyViolationError({
              message: "A desidentificação exige um provedor local.",
            });
        }
        const hasLocalDeidentifier =
          input.deidentifier?.kind === "local" || input.deidentifier?.kind === "openmed_pii";
        if (
          !hasLocalDeidentifier &&
          AiRole.literals.some((role) => {
            const provider = input[role];
            return provider?.kind === "cloud_zdr" && provider.requireDeidentification;
          })
        )
          throw new ZdrPolicyViolationError({
            message: "Cloud ZDR exige um modelo local de desidentificação configurado.",
          });
        return makeModelRegistry(input, {
          ...resolvedOptions,
          localPrefixCapabilityCache,
          ...(beforeDispatch && { beforeDispatch }),
          ...(cacheScope && { cacheSessionId: (provider) => affinity(cacheScope, provider) }),
          ...(cacheScope &&
            process.env.PLUMA_INKLING_PREFIX_CACHE === "1" && {
              localPrefixEnabled: (provider) =>
                localAiOptions?.managedResources?.isManagedAssistant(provider) === true,
            }),
          ...(cacheScope &&
            admission && {
              localPrefixAdmission: (provider) =>
                localAiOptions?.managedResources?.isManagedAssistant(provider)
                  ? {
                      admission,
                      scope: JSON.stringify([
                        cacheScope.vaultId,
                        cacheScope.actorId,
                        cacheScope.kind,
                        cacheScope.subjectId,
                        cacheScope.patientId ?? null,
                      ]),
                    }
                  : undefined,
            }),
          ...(overrides?.decision && {
            decisionModels: {
              ...resolvedOptions.decisionModels,
              score_router: overrides.decision,
              rx_selector: overrides.decision,
            },
          }),
        });
      };

      const fallback = make({});
      const managedProviders = () => localAiOptions?.managedResources?.overlay({}) ?? {};
      return Context.make(ModelRegistry, {
        get: (role, pii) =>
          Effect.flatMap(ActiveModelRegistry, (registry) => (registry ?? fallback).get(role, pii)),
        documentContinuation: () =>
          Effect.flatMap(
            ActiveModelRegistry,
            (registry) => (registry ?? fallback).documentContinuation?.() ?? Effect.succeed(false),
          ),
        stableAssistantContext: () =>
          Effect.flatMap(
            ActiveModelRegistry,
            (registry) =>
              (registry ?? fallback).stableAssistantContext?.() ?? Effect.succeed(false),
          ),
        sharedScoreSchema: () =>
          Effect.flatMap(
            ActiveModelRegistry,
            (registry) => (registry ?? fallback).sharedScoreSchema?.() ?? Effect.succeed(false),
          ),
        nativeCalculatorTools: () =>
          Effect.flatMap(ActiveModelRegistry, (registry) =>
            (registry ?? fallback).nativeCalculatorTools(),
          ),
        getDecisionModel: (role) =>
          Effect.flatMap(ActiveModelRegistry, (registry) =>
            (registry ?? fallback).getDecisionModel(role),
          ),
        getDeidentifierDetector: () =>
          Effect.flatMap(ActiveModelRegistry, (registry) =>
            (registry ?? fallback).getDeidentifierDetector(),
          ),
      }).pipe(
        Context.add(AiSettingsService, {
          getCalculatorDiscovery: (actor) =>
            clinical.perform(actor, ({ context }) => calculatorDiscovery(context)),
          changeCalculatorDiscovery: (actor, change) =>
            clinical.perform(actor, ({ context }) => changeCalculatorDiscovery(context, change)),
          setup: () => Effect.promise((signal) => inspectAiSetup(localAiOptions ?? {}, signal)),
          servicesStatus: (actor) =>
            clinical
              .perform(actor, ({ context }) => {
                const config = aiSettings(context);
                return localAiOptions?.managedResources?.overlay(config) ?? config;
              })
              .pipe(
                Effect.flatMap((effective) =>
                  Effect.promise((signal) =>
                    inspectAiServicesStatus(effective, localAiOptions ?? {}, signal),
                  ),
                ),
              ),
          proposalRoles: (config) => {
            const effective = localAiOptions?.managedResources?.overlay(config) ?? config;
            return {
              scribe: Boolean(effective.scribe || options.models?.scribe),
              score: Boolean(
                effective.score_router ||
                options.models?.score_router ||
                options.decisionModels?.score_router,
              ),
              rx: Boolean(
                effective.rx_selector ||
                options.models?.rx_selector ||
                options.decisionModels?.rx_selector,
              ),
            };
          },
          get: (actor) =>
            clinical.perform(actor, ({ context }) =>
              effectiveSettings(aiSettings(context), managedProviders()),
            ),
          put: (actor, input) =>
            clinical
              .perform(actor, ({ context }) => {
                if (input.score_router && input.score_router.kind !== "d1_2b")
                  throw new ZdrPolicyViolationError({
                    message:
                      "A seleção automática de escores exige o modelo de decisão local d1-2B.",
                  });
                const managed = localAiOptions?.managedResources;
                if (
                  input.deidentifier?.kind === "openmed_pii" &&
                  managed &&
                  !managed.resolveOpenMed() &&
                  !options.openMedPiiDetector
                ) {
                  const dir = localAiOptions?.localAiDirectory ?? defaultLocalAiDirectory();
                  if (
                    !findPythonBinary(dir) ||
                    !existsSync(join(dir, "pii_sidecar.py")) ||
                    !existsSync(join(dir, "models", "openmed-pii-pt", "model.safetensors"))
                  )
                    throw new ZdrPolicyViolationError({
                      message:
                        "Instale, teste e ative OpenMed PII em Recursos locais antes de salvar.",
                    });
                }
                const overrides = managedProviders();
                const managedRoles = AiRole.literals.filter(
                  (role) => overrides[role] !== undefined,
                );
                if (managedRoles.some((role) => input[role] !== undefined))
                  throw new AppError(
                    "Uma função é controlada pelo servidor. Confira os recursos locais ativos.",
                    409,
                  );
                const previous = aiSettings(context);
                const personal = {
                  ...input,
                  ...Object.fromEntries(
                    managedRoles
                      .filter((role) => previous[role])
                      .map((role) => [role, previous[role]]),
                  ),
                };
                make(personal);
                saveSettings(context, personal);
                return effectiveSettings(personal, overrides);
              })
              .pipe(
                Effect.tap(() =>
                  events.publish(
                    { type: "ai.settings.changed" },
                    { type: "user", userId: actor.id },
                  ),
                ),
              ),
          withSettings: (config, program, cacheScope, authority) =>
            Effect.gen(function* () {
              const overrides = yield* DeviceModelOverrides;
              const session = authority.sessionId ?? (yield* ClinicalRequestSession);
              const effective = localAiOptions?.managedResources?.overlay(config) ?? config;
              const authorized = <T>(read: (repo: NativeClinicalRepository) => T) =>
                clinical.perform(authority.actor, read).pipe(
                  Effect.provideService(ClinicalRequestSession, session),
                  Effect.mapError((error) =>
                    error instanceof AppError
                      ? error
                      : new AppError("Não foi possível confirmar a autorização de IA.", 409),
                  ),
                );
              const initialHead = yield* authorized(
                (repo) => settingsRecord(repo.context)?.revision.head ?? null,
              );
              const verifyRoute = (repo: NativeClinicalRepository) => {
                if (vaultAccessId(repo.context.vault) !== authority.vaultId)
                  throw new AppError("O cofre ativo mudou.", 409);
                repo.context.writePermission();
                const record = settingsRecord(repo.context);
                const personal = aiSettings(repo.context, record);
                const now = localAiOptions?.managedResources?.overlay(personal) ?? personal;
                // A detector or fallback serves its parent route. Restoring the old settings
                // after revocation cannot revive an already queued operation.
                if (
                  (record?.revision.head ?? null) !== initialHead ||
                  !isDeepStrictEqual(now, effective)
                )
                  throw new AppError("A rota de IA mudou. Inicie uma nova operação.", 409);
              };
              authority.onRoute?.(verifyRoute);
              const validate = authorized((repo) => {
                verifyRoute(repo);
                authority.verify?.(repo);
              });
              const guard: ModelDispatchGuard = async (_role, signal) => {
                signal?.throwIfAborted();
                await Effect.runPromise(validate, { ...(signal && { signal }) });
                signal?.throwIfAborted();
              };
              const selected = yield* Effect.try({
                try: () => {
                  if (
                    authority.scribeText === "local-or-pseudonymized" &&
                    effective.scribe?.kind !== "local" &&
                    !(
                      effective.scribe?.kind === "cloud_zdr" &&
                      effective.scribe.requireDeidentification
                    )
                  )
                    throw new ZdrPolicyViolationError({
                      message:
                        "Configure o Scribe local ou uma rota ZDR autorizada com pseudonimização local para revisar os rótulos.",
                    });
                  return make(effective, cacheScope, overrides, guard);
                },
                catch: (error) =>
                  error instanceof ZdrPolicyViolationError
                    ? error
                    : new ZdrPolicyViolationError({ message: "Configuração de IA inválida." }),
              });
              const output = yield* Effect.provideService(program, ActiveModelRegistry, selected);
              yield* validate;
              return output;
            }),
        }),
      );
    }),
  );
}
