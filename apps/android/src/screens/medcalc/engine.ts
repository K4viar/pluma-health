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
    expectedClinicalVersion?: string,
  ): Promise<(typeof MedCalcBatchEvaluation.Type)["results"][number]>;
}

export function calculatorEngine(hub: Pick<Hub, "origin" | "request">): CalculatorEngine {
  return {
    key: hub.origin,
    label: "Motor Lean do servidor",
    loadCatalog: async (signal) => {
      const catalog = await hub.request("/api/medcalc/calculators", MedCalcCatalog, { signal });
      const ids = new Set(catalog.calculators.map((entry) => entry.id));
      const hasBlankMetadata =
        !catalog.engineVersion.trim() ||
        catalog.calculators.some(
          (entry) =>
            !entry.id.trim() || !entry.clinicalVersion.trim() || !entry.engineVersion.trim(),
        );
      if (
        hasBlankMetadata ||
        catalog.count !== catalog.calculators.length ||
        ids.size !== catalog.calculators.length
      )
        throw new Error("Catálogo clínico inconsistente devolvido pelo servidor.");
      return catalog;
    },
    evaluate: async (id, input, signal, expectedClinicalVersion) => {
      const response = await hub.request("/api/medcalc/evaluate/batch", MedCalcBatchEvaluation, {
        method: "POST",
        body: { items: [{ calculatorId: id, input }] },
        signal,
      });
      const result = response.results[0];
      if (
        !result ||
        response.count !== 1 ||
        response.results.length !== 1 ||
        result.index !== 0 ||
        result.calculatorId !== id
      )
        throw new Error("A resposta do motor clínico não corresponde ao instrumento.");
      if (result.ok) {
        if (!result.clinicalVersion.trim() || !result.engineVersion.trim())
          throw new Error("A resposta do motor clínico omitiu a versão do algoritmo.");
        if (
          expectedClinicalVersion !== undefined &&
          result.clinicalVersion !== expectedClinicalVersion
        )
          throw new Error("A versão da calculadora mudou. Atualize o catálogo clínico.");
      }
      return result;
    },
  };
}
