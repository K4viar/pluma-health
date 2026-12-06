import {
  evaluateLeanEnvelope,
  getLeanCatalog,
  type ClinicalEngineAdapter,
  type ClinicalEvaluateOptions,
  type LeanEngineEnvelope,
} from "../lean/index";
import { withAbort } from "../lean/withAbort";
import { buildMcpToolDescriptors } from "./catalog";

/** Internal tool execution shares the external MCP catalog and Lean evaluator
 * without round-tripping through the HTTP JSON-RPC transport. */
export function createLocalMedCalcMcpClient(adapter?: ClinicalEngineAdapter) {
  let ready: Promise<ReturnType<typeof buildMcpToolDescriptors>> | undefined;
  const listTools = (options?: ClinicalEvaluateOptions) => {
    options?.signal?.throwIfAborted();
    ready ??= getLeanCatalog(undefined, adapter)
      .then(buildMcpToolDescriptors)
      .catch((error) => {
        ready = undefined;
        throw error;
      });
    return withAbort(ready, options?.signal);
  };
  return {
    listTools,
    async callCalculator(
      calculatorId: string,
      input: unknown,
      options?: ClinicalEvaluateOptions,
    ): Promise<LeanEngineEnvelope<unknown>> {
      const tools = await listTools(options);
      if (!tools.some((tool) => tool.calculatorId === calculatorId))
        throw new Error("Calculadora ausente no catálogo MCP.");
      const envelope = await evaluateLeanEnvelope(calculatorId, input, options, adapter);
      if (envelope.calculatorId !== calculatorId) throw new Error("Resultado MCP incompatível.");
      return envelope;
    },
  };
}
export type LocalMedCalcMcpClient = ReturnType<typeof createLocalMedCalcMcpClient>;
