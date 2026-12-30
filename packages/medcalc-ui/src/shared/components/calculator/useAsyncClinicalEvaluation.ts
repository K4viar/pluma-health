import { useCallback, useEffect, useState } from "react";

import {
  preloadLeanEngine,
  subscribeLeanEngineRecovery,
  type ClinicalEvaluateOptions,
  type ClinicalEvaluation,
} from "@pluma/medcalc-core/shared/clinical/index";

type AsyncEvaluator<TInput, TResult> = (
  input: TInput,
  options?: ClinicalEvaluateOptions,
) => Promise<ClinicalEvaluation<TResult>>;

export interface AsyncClinicalEvaluationState<TResult> {
  evaluation: ClinicalEvaluation<TResult> | null;
  isLoading: boolean;
  isRuntimeError: boolean;
  retry: () => void;
}

export function useAsyncClinicalEvaluation<TInput, TResult>(
  evaluate: AsyncEvaluator<TInput, TResult>,
  input: TInput | null,
): AsyncClinicalEvaluationState<TResult> {
  const [attempt, setAttempt] = useState(0);
  const [request, setRequest] = useState<{
    evaluate: AsyncEvaluator<TInput, TResult>;
    input: TInput;
    attempt: number;
    evaluation: ClinicalEvaluation<TResult>;
    isRuntimeError: boolean;
  } | null>(null);

  if (input === null && request !== null) setRequest(null);

  const retry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  useEffect(() => {
    void preloadLeanEngine().catch(() => {});
  }, []);

  useEffect(() => {
    if (input === null) return undefined;

    const controller = new AbortController();
    const complete = (evaluation: ClinicalEvaluation<TResult>, isRuntimeError: boolean) => {
      if (!controller.signal.aborted)
        setRequest({ evaluate, input, attempt, evaluation, isRuntimeError });
    };

    void evaluate(input, { signal: controller.signal }).then(
      (evaluation) => complete(evaluation, false),
      () => {
        if (controller.signal.aborted) return;
        complete(
          {
            ok: false,
            // Runtime failures are infrastructure, not clinical input:
            // never surface engine/HTTP jargon to the clinician.
            reason: "Não foi possível calcular agora. Suas entradas foram mantidas.",
          },
          true,
        );
      },
    );

    return () => controller.abort();
  }, [attempt, evaluate, input]);

  const currentRequest =
    request?.evaluate === evaluate && Object.is(request.input, input) && request.attempt === attempt
      ? request
      : null;
  const isRuntimeError = currentRequest?.isRuntimeError ?? false;

  useEffect(() => {
    if (!isRuntimeError || input === null) return undefined;
    const unsubscribeRecovery = subscribeLeanEngineRecovery(retry);
    if (typeof window === "undefined") return unsubscribeRecovery;
    window.addEventListener("online", retry);
    return () => {
      unsubscribeRecovery();
      window.removeEventListener("online", retry);
    };
  }, [input, isRuntimeError, retry]);

  return {
    evaluation: currentRequest?.evaluation ?? null,
    isLoading: input !== null && currentRequest === null,
    isRuntimeError,
    retry,
  };
}
