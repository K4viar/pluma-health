import { useCallback, useEffect, useState } from "react";

import {
  getLeanCalculatorSpec,
  subscribeLeanEngineRecovery,
  type ClinicalEvaluateOptions,
} from "@pluma/medcalc-core/shared/clinical/index";

type LeanDescriptorLoader<TKey, TData> = (
  key: TKey,
  options?: ClinicalEvaluateOptions,
) => Promise<TData>;

export function leanFormLoader<TData>(
  fromSchema: (schema: unknown) => TData,
): LeanDescriptorLoader<string, TData> {
  return async (calculatorId, options) =>
    fromSchema((await getLeanCalculatorSpec(calculatorId, options))?.inputSchema);
}

export interface LeanDescriptorState<TData> {
  status: "loading" | "ready" | "failed";
  data: TData | null;
  error: string | null;
  retry: () => void;
}

type DescriptorOutcome<TKey, TData> =
  | {
      load: LeanDescriptorLoader<TKey, TData>;
      key: TKey;
      attempt: number;
      status: "ready";
      data: TData;
    }
  | {
      load: LeanDescriptorLoader<TKey, TData>;
      key: TKey;
      attempt: number;
      status: "failed";
      error: string;
    };

export function useLeanDescriptor<TKey, TData>(
  load: LeanDescriptorLoader<TKey, TData>,
  key: TKey,
): LeanDescriptorState<TData> {
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState<DescriptorOutcome<TKey, TData> | null>(null);

  const retry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    void load(key, { signal: controller.signal }).then(
      (data) => {
        if (controller.signal.aborted) return undefined;
        return setOutcome({ load, key, attempt, status: "ready", data });
      },
      (reason: unknown) => {
        if (controller.signal.aborted) return;
        setOutcome({
          load,
          key,
          attempt,
          status: "failed",
          error:
            reason instanceof Error ? reason.message : "Falha ao carregar o descritor clínico.",
        });
      },
    );

    return () => controller.abort();
  }, [attempt, key, load]);

  const currentOutcome =
    outcome && outcome.load === load && Object.is(outcome.key, key) && outcome.attempt === attempt
      ? outcome
      : null;
  const isFailed = currentOutcome?.status === "failed";

  useEffect(() => {
    if (!isFailed) return undefined;
    const unsubscribeRecovery = subscribeLeanEngineRecovery(retry);
    if (typeof window === "undefined") return unsubscribeRecovery;
    window.addEventListener("online", retry);
    return () => {
      unsubscribeRecovery();
      window.removeEventListener("online", retry);
    };
  }, [isFailed, retry]);

  if (!currentOutcome) {
    return { status: "loading", data: null, error: null, retry };
  }

  if (currentOutcome.status === "failed") {
    return { status: "failed", data: null, error: currentOutcome.error, retry };
  }

  return { status: "ready", data: currentOutcome.data, error: null, retry };
}
