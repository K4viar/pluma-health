import type { ClinicalEngineAdapter, ClinicalEvaluateOptions } from "./types";

let resolveApiBaseUrl: () => string = () => "";

export function configureMedCalcBaseUrl(resolveBaseUrl: () => string): void {
  resolveApiBaseUrl = resolveBaseUrl;
}

function buildUrl(pathname: string): string {
  const base = resolveApiBaseUrl().replace(/\/+$/u, "");
  return `${base}${pathname}`;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

async function fetchMedCalc(
  pathname: string,
  init: RequestInit,
  options?: ClinicalEvaluateOptions,
): Promise<Response> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  try {
    return await fetch(buildUrl(pathname), {
      credentials: "include",
      ...init,
      ...(signal ? { signal } : {}),
    });
  } catch (error: unknown) {
    if (signal?.aborted || isAbortError(error)) throw error;
    throw new Error("Não foi possível conectar ao motor clínico Lean no servidor.", {
      cause: error,
    });
  }
}

async function readJsonPayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error: unknown) {
    throw new Error("Resposta inválida do motor clínico Lean no servidor.", { cause: error });
  }
}

function isEvaluationEnvelope(payload: unknown): payload is Record<string, unknown> {
  return (
    typeof payload === "object" && payload !== null && "ok" in payload && "calculatorId" in payload
  );
}

function extractErrorReason(payload: unknown, fallback: string): string {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "reason" in payload &&
    typeof payload.reason === "string" &&
    payload.reason.trim().length > 0
  ) {
    return payload.reason;
  }
  return fallback;
}

export const leanEngineAdapter: ClinicalEngineAdapter = {
  runtime: "lean-native",

  async preload(options) {
    const response = await fetchMedCalc("/api/medcalc/health", { method: "GET" }, options);
    if (!response.ok) {
      throw new Error(`Motor clínico Lean indisponível no servidor (HTTP ${response.status}).`);
    }
  },

  async evaluate(calculatorId, input, options) {
    const response = await fetchMedCalc(
      `/api/medcalc/calculators/${encodeURIComponent(calculatorId)}/evaluate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input ?? {}),
      },
      options,
    );
    if (
      response.status === 200 ||
      response.status === 400 ||
      response.status === 404 ||
      response.status === 422
    ) {
      const payload = await readJsonPayload(response);
      if (isEvaluationEnvelope(payload)) {
        if (payload.ok === true && response.status !== 200) {
          throw new Error(
            `Resposta inconsistente do motor clínico Lean no servidor (HTTP ${response.status}).`,
          );
        }
        if (payload.calculatorId !== calculatorId) {
          throw new Error("A resposta do motor clínico não corresponde ao instrumento solicitado.");
        }
        return payload;
      }
      throw new Error(
        extractErrorReason(
          payload,
          `Falha ao avaliar a calculadora no servidor (HTTP ${response.status}).`,
        ),
      );
    }
    throw new Error(
      `Falha ao executar o motor clínico Lean no servidor (HTTP ${response.status}).`,
    );
  },

  async getCalculatorSpec(calculatorId) {
    const response = await fetchMedCalc(
      `/api/medcalc/calculators/${encodeURIComponent(calculatorId)}`,
      { method: "GET" },
    );
    if (response.status === 200 || response.status === 404) {
      const payload = await readJsonPayload(response);
      if (
        typeof payload === "object" &&
        payload !== null &&
        "ok" in payload &&
        payload.ok === true &&
        "calculator" in payload &&
        typeof payload.calculator === "object" &&
        payload.calculator !== null &&
        "id" in payload.calculator &&
        payload.calculator.id !== calculatorId
      ) {
        throw new Error("O descritor devolvido não corresponde ao instrumento solicitado.");
      }
      return payload;
    }
    throw new Error(
      `Não foi possível carregar o descritor da calculadora no servidor (HTTP ${response.status}).`,
    );
  },
};
