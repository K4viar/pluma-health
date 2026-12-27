import { Option, Schema } from "effect";
import { leanEngineAdapter } from "#lean-engine";

let expectedClinicalVersionLookup: ((calculatorId: string) => string | undefined) | undefined;

export function registerExpectedClinicalVersionLookup(
  lookup: (calculatorId: string) => string | undefined,
): void {
  expectedClinicalVersionLookup = lookup;
}

import type { ClinicalEvaluation } from "../shared/clinical/contracts";
import type {
  ClinicalEngineAdapter,
  ClinicalEvaluateOptions,
  LeanCalculatorCatalogEntry,
  LeanCatalogResponse,
  LeanEngineEnvelope,
  LeanEngineInfo,
  NativeClinicalEngineAdapter,
} from "./types";
import { withAbort } from "./withAbort";
import {
  leanCalculatorSpecSchema,
  leanCatalogSchema,
  leanEngineInfoSchema,
  leanEnvelopeSchema,
} from "./responseSchemas";

export type {
  ClinicalEngineAdapter,
  ClinicalEngineRuntime,
  ClinicalEvaluateOptions,
  ClinicalVerificationReport,
  ClinicalVerificationStatus,
  EvidenceClaim,
  EvidenceKind,
  EvidenceSource,
  EvidenceSupport,
  LeanCalculatorCatalogEntry,
  LeanCatalogResponse,
  LeanEngineEnvelope,
  LeanEngineErrorEnvelope,
  LeanEngineInfo,
  LeanEngineOkEnvelope,
  NativeClinicalEngineAdapter,
  ScientificEvidence,
} from "./types";

const catalogs = new WeakMap<ClinicalEngineAdapter, Promise<LeanCatalogResponse>>();
const calculatorSpecs = new WeakMap<
  ClinicalEngineAdapter,
  Map<string, Promise<LeanCalculatorCatalogEntry | null>>
>();
const recoveryStates = new WeakMap<
  ClinicalEngineAdapter,
  { hasFailure: boolean; listeners: Set<() => void> }
>();

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function getRecoveryState(adapter: ClinicalEngineAdapter) {
  let state = recoveryStates.get(adapter);
  if (!state) {
    state = { hasFailure: false, listeners: new Set() };
    recoveryStates.set(adapter, state);
  }
  return state;
}

function recordEngineSuccess(adapter: ClinicalEngineAdapter): void {
  const state = recoveryStates.get(adapter);
  if (!state?.hasFailure) return;
  state.hasFailure = false;
  for (const listener of state.listeners) listener();
}

function recordEngineFailure(adapter: ClinicalEngineAdapter, error: unknown): void {
  if (isAbortError(error)) return;
  preloads.delete(adapter);
  getRecoveryState(adapter).hasFailure = true;
}

function trackEngineCall<TValue>(
  adapter: ClinicalEngineAdapter,
  promise: Promise<TValue>,
): Promise<TValue> {
  return promise.then(
    (value) => {
      recordEngineSuccess(adapter);
      return value;
    },
    (error: unknown) => {
      recordEngineFailure(adapter, error);
      throw error;
    },
  );
}

export function subscribeLeanEngineRecovery(
  listener: () => void,
  adapter: ClinicalEngineAdapter = leanEngineAdapter,
): () => void {
  const state = getRecoveryState(adapter);
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

// Every calculator mount preloads the engine; without dedupe each mount is a
// health RPC that can occupy (or spawn) a Lean pool worker. Share one
// in-flight preload per adapter and reuse a recent success briefly. This is
// only a best-effort warm-up: evaluation itself always goes to the engine,
// and a failed preload is never cached.
const preloads = new WeakMap<
  ClinicalEngineAdapter,
  { promise: Promise<void>; freshUntil: number }
>();
const preloadFreshMs = 30_000;

export function preloadLeanEngine(
  options?: ClinicalEvaluateOptions,
  adapter: ClinicalEngineAdapter = leanEngineAdapter,
): Promise<void> {
  if (options?.signal) return trackEngineCall(adapter, adapter.preload(options));
  const now = Date.now();
  const existing = preloads.get(adapter);
  if (existing && existing.freshUntil > now) return existing.promise;
  // Cap in-flight deduplication to preloadFreshMs so a hung preload never
  // locks out future mounts indefinitely; successful completion refreshes the window.
  const entry = {
    freshUntil: now + preloadFreshMs,
    promise: trackEngineCall(adapter, adapter.preload(options)).then(
      () => {
        entry.freshUntil = Date.now() + preloadFreshMs;
        return undefined;
      },
      (error: unknown) => {
        if (preloads.get(adapter) === entry) preloads.delete(adapter);
        throw error;
      },
    ),
  };
  preloads.set(adapter, entry);
  return entry.promise;
}

function assertEnvelopeIdentity(
  calculatorId: string,
  parsed: Omit<LeanEngineEnvelope<unknown>, "engineRuntime">,
  options?: ClinicalEvaluateOptions,
): void {
  if (parsed.calculatorId !== calculatorId) {
    throw new Error("A resposta do motor clínico não corresponde ao instrumento solicitado.");
  }
  if (parsed.ok) {
    if (!parsed.clinicalVersion.trim() || !parsed.engineVersion.trim()) {
      throw new Error("A resposta do motor clínico omitiu a versão do algoritmo.");
    }
    if (
      options?.expectedClinicalVersion !== undefined &&
      parsed.clinicalVersion !== options.expectedClinicalVersion
    ) {
      throw new Error("A versão clínica devolvida pelo motor divergiu da versão esperada.");
    }
    if (
      options?.expectedEngineVersion !== undefined &&
      parsed.engineVersion !== options.expectedEngineVersion
    ) {
      throw new Error("A versão do motor clínico divergiu da versão esperada.");
    }
  }
}

export async function evaluateLeanEnvelope(
  calculatorId: string,
  input: unknown,
  options?: ClinicalEvaluateOptions,
  adapter: ClinicalEngineAdapter = leanEngineAdapter,
): Promise<LeanEngineEnvelope<unknown>> {
  const parsed = Schema.decodeUnknownSync(leanEnvelopeSchema)(
    await trackEngineCall(adapter, adapter.evaluate(calculatorId, input ?? null, options)),
  );
  assertEnvelopeIdentity(calculatorId, parsed, options);
  return {
    ...parsed,
    engineRuntime: adapter.runtime,
  };
}

export async function evaluateLeanJson(
  calculatorId: string,
  inputJson: string,
  options: ClinicalEvaluateOptions,
  adapter: NativeClinicalEngineAdapter,
): Promise<LeanEngineEnvelope<unknown>> {
  const parsed = Schema.decodeUnknownSync(leanEnvelopeSchema)(
    await trackEngineCall(adapter, adapter.evaluateJson(calculatorId, inputJson, options)),
  );
  assertEnvelopeIdentity(calculatorId, parsed, options);
  return { ...parsed, engineRuntime: adapter.runtime };
}

export async function evaluateLeanCalculator<TResult>(
  calculatorId: string,
  input: unknown,
  resultSchema: Schema.Decoder<TResult>,
  options?: ClinicalEvaluateOptions,
  adapter: ClinicalEngineAdapter = leanEngineAdapter,
): Promise<ClinicalEvaluation<TResult>> {
  const expectedClinicalVersion =
    options?.expectedClinicalVersion ?? expectedClinicalVersionLookup?.(calculatorId);
  const envelope = await evaluateLeanEnvelope(
    calculatorId,
    input,
    expectedClinicalVersion === undefined ? options : { ...options, expectedClinicalVersion },
    adapter,
  );
  if (!envelope.ok) {
    const { reason, fieldErrors } = envelope;
    return { ok: false, reason, ...(fieldErrors && { fieldErrors }) };
  }
  const result = Schema.decodeUnknownOption(resultSchema)(envelope.value);
  if (!Option.isSome(result))
    throw new Error("O núcleo Lean retornou um resultado clínico incompatível.");
  return { ok: true, value: result.value };
}

export async function getLeanCatalog(
  options?: ClinicalEvaluateOptions,
  adapter: ClinicalEngineAdapter = leanEngineAdapter,
): Promise<LeanCatalogResponse> {
  if (!("getCatalog" in adapter) || typeof adapter.getCatalog !== "function") {
    throw new Error("O catálogo clínico requer o núcleo Lean nativo.");
  }
  options?.signal?.throwIfAborted();
  let pending = catalogs.get(adapter);
  if (!pending) {
    pending = trackEngineCall(
      adapter,
      Promise.resolve(adapter.getCatalog()).then((value: unknown) => {
        const parsed = Schema.decodeUnknownSync(leanCatalogSchema)(value);
        const ids = new Set(parsed.calculators.map((entry) => entry.id));
        if (parsed.count !== parsed.calculators.length || ids.size !== parsed.calculators.length) {
          throw new Error("Catálogo clínico inconsistente devolvido pelo motor.");
        }
        return parsed;
      }),
    ).catch((error: unknown) => {
      catalogs.delete(adapter);
      throw error;
    });
    catalogs.set(adapter, pending);
  }
  return withAbort(pending, options?.signal);
}

export async function getLeanCalculatorSpec(
  calculatorId: string,
  options?: ClinicalEvaluateOptions,
  adapter: ClinicalEngineAdapter = leanEngineAdapter,
): Promise<LeanCalculatorCatalogEntry | null> {
  options?.signal?.throwIfAborted();
  let specs = calculatorSpecs.get(adapter);
  if (!specs) {
    specs = new Map();
    calculatorSpecs.set(adapter, specs);
  }

  let pending = specs.get(calculatorId);
  if (!pending) {
    const load = async () => {
      const result = Schema.decodeUnknownSync(leanCalculatorSpecSchema)(
        await adapter.getCalculatorSpec(calculatorId),
      );
      if (result.ok) {
        if (result.calculator.id !== calculatorId) {
          throw new Error("O descritor devolvido não corresponde ao instrumento solicitado.");
        }
        return result.calculator;
      }
      if (result.code === "UNKNOWN_CALCULATOR") return null;
      throw new Error("Erro ao carregar o descritor clínico.");
    };
    const cache = specs;
    pending = trackEngineCall(adapter, load()).then(
      (calculator) => {
        if (!calculator) cache.delete(calculatorId);
        return calculator;
      },
      (error: unknown) => {
        cache.delete(calculatorId);
        throw error;
      },
    );
    cache.set(calculatorId, pending);
  }
  return withAbort(pending, options?.signal);
}

export async function getLeanEngineInfo(
  options?: ClinicalEvaluateOptions,
  adapter: ClinicalEngineAdapter = leanEngineAdapter,
): Promise<LeanEngineInfo> {
  if (!("getEngineInfo" in adapter) || typeof adapter.getEngineInfo !== "function") {
    throw new Error("As informações do motor clínico requerem o núcleo Lean nativo.");
  }
  const parsed = Schema.decodeUnknownSync(leanEngineInfoSchema)(
    await trackEngineCall(adapter, adapter.getEngineInfo(options)),
  );
  return {
    ...parsed,
    engineRuntime: adapter.runtime,
  };
}
