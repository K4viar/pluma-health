import { MedCalcBatchEvaluation, MedCalcCatalog } from "@pluma/contracts/medcalc/http";
import type { Hub } from "../../hub";

export interface CalculatorEngine {
  key: string;
  label: string;
  loadCatalog(signal: AbortSignal): Promise<typeof MedCalcCatalog.Type>;
  evaluate(
    id: string,
    input: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<(typeof MedCalcBatchEvaluation.Type)["results"][number]>;
}

export function calculatorEngine(hub: Hub): CalculatorEngine {
  return {
    key: hub.origin,
    label: "Motor Lean do servidor",
    loadCatalog: (signal) => hub.request("/api/medcalc/calculators", MedCalcCatalog, { signal }),
    evaluate: async (id, input, signal) => {
      const response = await hub.request("/api/medcalc/evaluate/batch", MedCalcBatchEvaluation, {
        method: "POST",
        body: { items: [{ calculatorId: id, input }] },
        signal,
      });
      const result = response.results[0];
      if (!result || result.calculatorId !== id || response.count !== 1)
        throw new Error("A resposta do motor clínico não corresponde ao instrumento.");
      return result;
    },
  };
}
