import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  AiRole,
  type CloudZdrProvider,
  aiRoleLabels,
  type AiProviderConfig,
  type DecisionModelProvider,
  type LocalProvider,
  type NemotronProvider,
  type OpenMedPiiProvider,
} from "@pluma/contracts/ai/provider-config";
import { encounterProposalTimeoutSeconds } from "@pluma/contracts/realtime/encounter-api";
import { ZdrPolicyViolationError } from "@pluma/contracts/primitives/errors";
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import { Context, Effect, Layer } from "effect";
import { AiPipelineError } from "./model-output";
import type { DecisionModel } from "./decision-model";
import { openRouterZdrTransform } from "./cache-routing";
import { createLocalPrefixFetch } from "./local-prefix-cache";
import type { PrefixAdmission } from "./prefix-admission";
import {
  assertZdrPolicy,
  modelDetector,
  withZdrTextPolicy,
  type ContextPii,
  type DeidentifierDetector,
  type ZdrAllowlistEntry,
} from "./deidentification";

export type InjectedModel = Parameters<typeof wrapLanguageModel>[0]["model"];

export type ModelObservation = {
  readonly role: AiRole;
  readonly backend: "local" | "cloud" | "injected";
  readonly durationMs: number;
  readonly success: boolean;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
};

export function withModelObservation(
  model: InjectedModel,
  role: AiRole,
  backend: ModelObservation["backend"],
  observe: (observation: ModelObservation) => void,
): InjectedModel {
  const start = () => {
    const began = performance.now();
    let recorded = false;
    return (
      success: boolean,
      usage?: {
        inputTokens: { total: number | undefined };
        outputTokens: { total: number | undefined };
      },
    ) => {
      if (recorded) return;
      recorded = true;
      try {
        observe({
          role,
          backend,
          durationMs: performance.now() - began,
          success,
          ...(usage?.inputTokens.total !== undefined && { inputTokens: usage.inputTokens.total }),
          ...(usage?.outputTokens.total !== undefined && {
            outputTokens: usage.outputTokens.total,
          }),
        });
      } catch {
        /* Observability must not affect model execution. */
      }
    };
  };
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      async wrapGenerate({ doGenerate }) {
        const done = start();
        try {
          const result = await doGenerate();
          done(true, result.usage);
          return result;
        } catch (error) {
          done(false);
          throw error;
        }
      },
      async wrapStream({ doStream }) {
        const done = start();
        try {
          const result = await doStream();
          const reader = result.stream.getReader();
          let failed = false;
          const stream = new ReadableStream<
            NonNullable<Awaited<ReturnType<typeof reader.read>>["value"]>
          >({
            async pull(controller) {
              try {
                const chunk = await reader.read();
                if (chunk.done) {
                  done(false);
                  controller.close();
                } else {
                  if (chunk.value.type === "error") failed = true;
                  if (chunk.value.type === "finish") done(!failed, chunk.value.usage);
                  controller.enqueue(chunk.value);
                }
              } catch (error) {
                done(false);
                controller.error(error);
              }
            },
            async cancel(reason) {
              try {
                await reader.cancel(reason);
              } finally {
                done(false);
              }
            },
          });
          return { ...result, stream };
        } catch (error) {
          done(false);
          throw error;
        }
      },
    },
  });
}

export function withModelLease(
  model: InjectedModel,
  runWithLease: <T>(signal: AbortSignal | undefined, work: () => PromiseLike<T>) => Promise<T>,
): InjectedModel {
  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v4",
    wrapGenerate({ doGenerate, params }) {
      return runWithLease(params.abortSignal, doGenerate);
    },
    wrapStream({ doStream, params }) {
      return new Promise((resolve, reject) => {
        void runWithLease(params.abortSignal, async () => {
          const result = await doStream();
          const reader = result.stream.getReader();
          const lease = Promise.withResolvers<void>();
          const signal = params.abortSignal;
          let finished = false;
          let aborting = false;
          type Part = NonNullable<Awaited<ReturnType<typeof reader.read>>["value"]>;
          let output: ReadableStreamDefaultController<Part> | undefined;
          const finish = () => {
            if (finished) return;
            finished = true;
            signal?.removeEventListener("abort", onAbort);
            lease.resolve();
          };
          const onAbort = () => {
            if (finished || aborting) return;
            aborting = true;
            output?.error(signal?.reason);
            // Even if the downstream consumer has not read its first chunk,
            // cancel the upstream stream and settle its model lease.
            void reader
              .cancel(signal?.reason)
              .catch(() => {})
              .finally(finish);
          };
          const stream = new ReadableStream<Part>({
            start(controller) {
              output = controller;
            },
            async pull(controller) {
              try {
                const chunk = await reader.read();
                if (aborting) return;
                if (chunk.done) {
                  finish();
                  controller.close();
                } else controller.enqueue(chunk.value);
              } catch (error) {
                if (aborting) return;
                finish();
                controller.error(error);
              }
            },
            async cancel(reason) {
              try {
                await reader.cancel(reason);
              } finally {
                finish();
              }
            },
          });
          signal?.addEventListener("abort", onAbort, { once: true });
          if (signal?.aborted) onAbort();
          resolve({ ...result, stream });
          await lease.promise;
        }).catch(reject);
      });
    },
  };
  return wrapLanguageModel({ model, middleware });
}
export type DecisionRole = "score_router" | "rx_selector";
export type AnyRoleProvider =
  AiProviderConfig | NemotronProvider | OpenMedPiiProvider | DecisionModelProvider;
export type RegistryRoleConfig = Partial<Record<AiRole, AnyRoleProvider>>;

export type ModelDispatchGuard = (role: AiRole, signal?: AbortSignal | null) => Promise<void>;

export function localEndpoint(baseUrl: string): URL {
  const url = URL.parse(baseUrl);
  if (
    !url ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new ZdrPolicyViolationError({
      message: "Configure um endpoint local no servidor da clínica.",
    });
  return url;
}

function guardedModel(
  model: InjectedModel,
  role: AiRole,
  check?: ModelDispatchGuard,
): InjectedModel {
  if (!check) return model;
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      async wrapGenerate({ params, doGenerate }) {
        await check(role, params.abortSignal);
        return doGenerate();
      },
      async wrapStream({ params, doStream }) {
        await check(role, params.abortSignal);
        return doStream();
      },
    },
  });
}

export interface ModelRegistryOptions {
  readonly beforeDispatch?: ModelDispatchGuard;
  readonly allowlist?: readonly ZdrAllowlistEntry[];
  readonly resolveApiKey?: (ref: string) => string | undefined;
  readonly cacheSessionId?: (provider: CloudZdrProvider) => string;
  readonly localPrefixEnabled?: (provider: LocalProvider) => boolean;
  readonly localPrefixAdmission?: (
    provider: LocalProvider,
  ) => { readonly admission: PrefixAdmission; readonly scope: string } | undefined;
  readonly models?: Partial<Record<AiRole, InjectedModel>>;
  readonly nativeCalculatorTools?: boolean;
  readonly experimentalCalculatorBatch?: boolean;
  readonly experimentalSemanticSinglePass?: boolean;
  readonly experimentalDraftRetrieval?: boolean;
  readonly experimentalDocumentContinuation?: boolean;
  readonly experimentalStableAssistantContext?: boolean;
  readonly experimentalIncrementalEvidencePrefix?: boolean;
  readonly experimentalSharedScoreSchema?: boolean;
  readonly experimentalAdaptiveScoreReasoning?: boolean;
  readonly decisionModels?: Partial<Record<DecisionRole, DecisionModel>>;
  readonly openMedPiiDetector?: DeidentifierDetector;
  readonly d1DecisionModel?: DecisionModel;
  readonly authorizeCloudRequest?: (
    role: AiRole,
    body: unknown,
    model: string,
    routing?: (body: Record<string, unknown>) => Record<string, unknown>,
  ) => string;
  readonly observeModel?: (observation: ModelObservation) => void;
  readonly wrapLocalModel?: (
    role: AiRole,
    model: InjectedModel,
    config: LocalProvider,
  ) => InjectedModel;
}

export class ModelRegistry extends Context.Service<
  ModelRegistry,
  {
    readonly get: (
      role: AiRole,
      contextPii?: ContextPii,
    ) => Effect.Effect<InjectedModel, ZdrPolicyViolationError>;
    readonly nativeCalculatorTools: () => Effect.Effect<boolean>;
    readonly experimentalCalculatorBatch?: boolean;
    readonly experimentalSemanticSinglePass?: boolean;
    readonly experimentalDraftRetrieval?: boolean;
    readonly documentContinuation?: () => Effect.Effect<boolean>;
    readonly stableAssistantContext?: () => Effect.Effect<boolean>;
    readonly sharedScoreSchema?: () => Effect.Effect<boolean>;
    readonly experimentalAdaptiveScoreReasoning?: boolean;
    readonly getDecisionModel: (
      role: DecisionRole,
    ) => Effect.Effect<DecisionModel | undefined, ZdrPolicyViolationError>;
    readonly getDeidentifierDetector: () => Effect.Effect<
      DeidentifierDetector | undefined,
      ZdrPolicyViolationError
    >;
  }
>()("@pluma/ai-pipeline/ModelRegistry") {}

/** Shared OpenAI-compatible adapter; clinical policy remains in the registry. */
export function createCompatibleTextModel(
  config: Parameters<typeof createOpenAICompatible>[0],
  modelId: string,
): InjectedModel {
  const model = createOpenAICompatible(config).languageModel(modelId);
  if (config?.supportsStructuredOutputs) return model;
  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v4",
    transformParams: async ({ params }) => {
      const format = params.responseFormat;
      if (format?.type !== "json" || !format.schema) return params;
      return {
        ...params,
        prompt: [
          {
            role: "system",
            content: `Return only JSON conforming to this schema: ${JSON.stringify(format.schema)}`,
          },
          ...params.prompt,
        ],
        responseFormat: { type: "json" },
      };
    },
  };
  return wrapLanguageModel({ model, middleware });
}

function localModel(
  role: AiRole,
  config: LocalProvider,
  wrapLocalModel?: ModelRegistryOptions["wrapLocalModel"],
  localPrefixAdmission?: ModelRegistryOptions["localPrefixAdmission"],
  incrementalEvidence = false,
  pinEnabled = false,
  guard?: ModelDispatchGuard,
): InjectedModel {
  const base = createCompatibleTextModel(
    {
      name: "local",
      baseURL: config.baseUrl,
      ...(config.apiKey && { apiKey: config.apiKey }),
      supportsStructuredOutputs: true,
      fetch: createLocalPrefixFetch(
        config,
        encounterProposalTimeoutSeconds * 1000,
        async (input, init) => {
          await guard?.(role, init?.signal);
          return fetch(input, { ...init, redirect: "error", proxy: false });
        },
        localPrefixAdmission?.(config),
        incrementalEvidence,
        pinEnabled,
      ),
    },
    config.model,
  );
  return wrapLocalModel ? wrapLocalModel(role, base, config) : base;
}

export function makeModelRegistry(
  config: RegistryRoleConfig,
  options: ModelRegistryOptions = {},
): Context.Service.Shape<typeof ModelRegistry> {
  const deidentifier = config.deidentifier;
  if ((deidentifier as { kind?: string } | undefined)?.kind === "cloud_zdr") {
    throw new ZdrPolicyViolationError({ message: "A desidentificação exige um provedor local." });
  }
  if ((config.stt as { kind?: string } | undefined)?.kind === "cloud_zdr") {
    throw new ZdrPolicyViolationError({ message: "A transcrição exige um provedor local." });
  }
  for (const role of AiRole.literals) {
    const provider = config[role];
    if (provider?.kind === "local") localEndpoint(provider.baseUrl);
  }
  const rawDeidentifierModel =
    deidentifier?.kind === "openmed_pii"
      ? undefined
      : (options.models?.deidentifier ??
        (deidentifier?.kind === "local"
          ? localModel(
              "deidentifier",
              deidentifier,
              options.wrapLocalModel,
              undefined,
              false,
              false,
              options.beforeDispatch,
            )
          : undefined));
  const observedDeidentifierModel =
    rawDeidentifierModel && options.observeModel
      ? withModelObservation(
          rawDeidentifierModel,
          "deidentifier",
          options.models?.deidentifier ? "injected" : "local",
          options.observeModel,
        )
      : rawDeidentifierModel;
  const deidentifierModel =
    observedDeidentifierModel &&
    guardedModel(observedDeidentifierModel, "deidentifier", options.beforeDispatch);
  const dispatch = options.beforeDispatch;
  const detector = deidentifier?.kind === "openmed_pii" ? options.openMedPiiDetector : undefined;
  const deidentifierDetector: DeidentifierDetector | undefined =
    detector &&
    (async (texts, pii, signal) => {
      await dispatch?.("deidentifier", signal);
      return detector(texts, pii, signal, dispatch && ((s) => dispatch("deidentifier", s)));
    });
  const allowlist =
    options.allowlist?.map((entry) => ({
      ...entry,
      models: [...entry.models],
      ...(entry.openRouter && {
        openRouter: { ...entry.openRouter, providers: [...entry.openRouter.providers] },
      }),
    })) ?? [];
  const factories = new Map<AiRole, (contextPii?: ContextPii) => InjectedModel>();
  const decisions = new Map<DecisionRole, DecisionModel>();
  if (deidentifierModel) factories.set("deidentifier", () => deidentifierModel);

  for (const role of AiRole.literals) {
    if (role === "deidentifier") continue;
    const configured = config[role];
    const injected = options.models?.[role];
    if (role === "score_router" || role === "rx_selector") {
      const injectedDecision = options.decisionModels?.[role];
      if (injectedDecision) {
        decisions.set(role, injectedDecision);
        continue;
      }
      if (configured?.kind === "d1_2b") {
        if (!options.d1DecisionModel) {
          throw new ZdrPolicyViolationError({
            message: "O modelo local de decisão d1-2B não está disponível no servidor da clínica.",
          });
        }
        decisions.set(role, options.d1DecisionModel);
        continue;
      }
    }
    if (configured?.kind === "nemotron") continue;
    if (configured?.kind === "cloud_zdr") {
      const provider = { ...configured };
      assertZdrPolicy(provider, allowlist);
      const routeTransform = openRouterZdrTransform(
        provider,
        allowlist,
        options.cacheSessionId?.(provider),
      );
      if (injected && (routeTransform || options.authorizeCloudRequest)) {
        // An injected model's own transport never runs the route transform or
        // the managed authorization, so the per-request ZDR flags and the
        // quota/byte checks would silently be skipped. Fail closed instead.
        throw new ZdrPolicyViolationError({
          message:
            "Modelo injetado não pode substituir o transporte ZDR: o guardrail de roteamento e a autorização gerenciada seriam ignorados.",
        });
      }
      if (provider.requireDeidentification && !deidentifierModel && !deidentifierDetector) {
        throw new ZdrPolicyViolationError({
          message: "Cloud ZDR exige um modelo local de desidentificação configurado.",
        });
      }
      const apiKey = injected ? undefined : options.resolveApiKey?.(provider.apiKeyRef);
      if (!injected && !apiKey) {
        throw new ZdrPolicyViolationError({ message: "Credencial do provedor ZDR indisponível." });
      }
      const endpoint = new URL(provider.baseUrl.replace(/\/$/u, "") + "/chat/completions");
      const model =
        injected ??
        createOpenAICompatible({
          name: provider.providerId,
          baseURL: provider.baseUrl,
          ...(apiKey && { apiKey }),
          supportsStructuredOutputs: true,
          fetch: Object.assign(
            async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
              const url = new URL(input instanceof Request ? input.url : input);
              if (url.href !== endpoint.href || init?.method !== "POST") {
                throw new ZdrPolicyViolationError({
                  message: "Destino fora do endpoint ZDR autorizado.",
                });
              }
              await options.beforeDispatch?.(role, init?.signal);
              if (options.resolveApiKey?.(provider.apiKeyRef) !== apiKey)
                throw new ZdrPolicyViolationError({
                  message: "A credencial do provedor ZDR mudou. Inicie uma nova operação.",
                });
              // Only this server-controlled transform may add routing metadata
              // after validation. Managed authorization checks the final wire size.
              let body = options.authorizeCloudRequest?.(
                role,
                init?.body,
                provider.model,
                routeTransform,
              );
              if (options.authorizeCloudRequest && typeof body !== "string")
                throw new ZdrPolicyViolationError({
                  message: "Autorização ZDR gerenciada inválida.",
                });
              if (body === undefined && routeTransform) {
                if (typeof init?.body !== "string")
                  throw new ZdrPolicyViolationError({ message: "Solicitação ZDR inválida." });
                body = JSON.stringify(routeTransform(JSON.parse(init.body)));
              }
              const headers = new Headers(init?.headers);
              if (body !== undefined) headers.delete("content-length");
              return fetch(input, {
                ...init,
                ...(body !== undefined && { body, headers }),
                redirect: "error",
                timeout: encounterProposalTimeoutSeconds * 1000,
              });
            },
            { preconnect() {} },
          ),
        }).languageModel(provider.model);
      factories.set(role, (contextPii) =>
        withZdrTextPolicy(
          options.observeModel
            ? withModelObservation(
                guardedModel(model, role, injected ? options.beforeDispatch : undefined),
                role,
                injected ? "injected" : "cloud",
                options.observeModel,
              )
            : guardedModel(model, role, injected ? options.beforeDispatch : undefined),
          provider,
          {
            allowlist,
            ...(deidentifierDetector
              ? { deidentifierDetector }
              : deidentifierModel
                ? { deidentifierModel }
                : {}),
            ...(contextPii && { contextPii }),
          },
        ),
      );
    } else if (injected || configured?.kind === "local") {
      const model =
        injected ??
        (configured?.kind === "local"
          ? localModel(
              role,
              configured,
              options.wrapLocalModel,
              options.localPrefixAdmission,
              options.experimentalIncrementalEvidencePrefix === true,
              options.localPrefixEnabled?.(configured) === true,
              options.beforeDispatch,
            )
          : undefined);
      if (model) {
        const observed = options.observeModel
          ? withModelObservation(model, role, injected ? "injected" : "local", options.observeModel)
          : model;
        factories.set(role, () => guardedModel(observed, role, options.beforeDispatch));
      }
    }
  }

  return {
    get: (role, contextPii) =>
      Effect.try({
        try: () => {
          const factory =
            factories.get(role) ??
            (role === "score_extractor" && config.scribe?.kind !== "cloud_zdr"
              ? factories.get("scribe")
              : undefined);
          if (!factory)
            throw new ZdrPolicyViolationError({
              message: `${aiRoleLabels[role]} está sem provedor. Abra as configurações de IA.`,
            });
          return factory(contextPii);
        },
        catch: (error) =>
          error instanceof ZdrPolicyViolationError
            ? error
            : new ZdrPolicyViolationError({ message: "Configuração de IA inválida." }),
      }),
    experimentalCalculatorBatch: options.experimentalCalculatorBatch === true,
    experimentalSemanticSinglePass: options.experimentalSemanticSinglePass === true,
    experimentalDraftRetrieval: options.experimentalDraftRetrieval === true,
    documentContinuation: () =>
      Effect.succeed(
        options.experimentalDocumentContinuation === true && config.scribe?.kind !== "cloud_zdr",
      ),
    stableAssistantContext: () =>
      Effect.succeed(
        options.experimentalStableAssistantContext === true && config.scribe?.kind !== "cloud_zdr",
      ),
    sharedScoreSchema: () =>
      Effect.succeed(
        options.experimentalSharedScoreSchema === true &&
          (config.score_extractor ?? config.scribe)?.kind !== "cloud_zdr",
      ),
    experimentalAdaptiveScoreReasoning:
      options.experimentalAdaptiveScoreReasoning === true &&
      Boolean(options.models?.score_extractor ?? options.models?.scribe) &&
      (config.score_extractor ?? config.scribe)?.kind !== "cloud_zdr",
    nativeCalculatorTools: () => {
      const provider = config.score_extractor ?? config.scribe;
      return Effect.succeed(
        provider?.kind !== "cloud_zdr" &&
          (options.nativeCalculatorTools ??
            (provider?.kind === "local" && provider.calculatorTools !== "structured")),
      );
    },
    getDecisionModel: (role) => {
      const decision = decisions.get(role),
        guard = options.beforeDispatch;
      if (!decision || !guard) return Effect.succeed(decision);
      return Effect.succeed({
        decide: (state, questions) =>
          Effect.tryPromise({
            try: (signal) => guard(role, signal),
            catch: () =>
              new AiPipelineError({ message: "Não foi possível autorizar a decisão local." }),
          }).pipe(
            Effect.flatMap(() =>
              decision.decide(state, questions, (signal) => guard(role, signal)),
            ),
          ),
      });
    },
    getDeidentifierDetector: () =>
      Effect.succeed(
        deidentifierDetector ?? (deidentifierModel ? modelDetector(deidentifierModel) : undefined),
      ),
  };
}

export function modelRegistryLayer(config: RegistryRoleConfig, options?: ModelRegistryOptions) {
  return Layer.effect(
    ModelRegistry,
    Effect.try({
      try: () => makeModelRegistry(config, options),
      catch: (error) =>
        error instanceof ZdrPolicyViolationError
          ? error
          : new ZdrPolicyViolationError({ message: "Configuração de IA inválida." }),
    }),
  );
}
