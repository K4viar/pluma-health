import { Schema } from "effect";
import type {
  ClinicalEngineAdapter,
  ClinicalEvaluateOptions,
  LeanEngineEnvelope,
} from "../lean/index";
import { leanEnvelopeSchema } from "../lean/responseSchemas";
import { withAbort } from "../lean/withAbort";
import { calculatorToolName } from "./catalog";
import { createMedCalcMcpHandler } from "./handler";
import { MCP_DEFAULT_VERSION } from "./version";

const rpc = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.String,
  result: Schema.Unknown,
});
const descriptor = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  description: Schema.String,
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
});
const catalog = Schema.Struct({ tools: Schema.Array(descriptor) });
const callResult = Schema.Struct({ structuredContent: Schema.Unknown, isError: Schema.Boolean });
const handshake = Schema.Struct({ protocolVersion: Schema.Literal(MCP_DEFAULT_VERSION) });

/** Internal MCP transport uses the same serialized JSON-RPC handler as /mcp.
 * It exposes only calculator discovery/evaluation, never chart state or writes. */
export function createLocalMedCalcMcpClient(adapter?: ClinicalEngineAdapter) {
  const handler = createMedCalcMcpHandler(adapter);
  const request = async (method: string, params: unknown, options?: ClinicalEvaluateOptions) => {
    options?.signal?.throwIfAborted();
    const id = crypto.randomUUID();
    const response = await handler(JSON.stringify({ jsonrpc: "2.0", id, method, params }), {
      ...options,
      protocolVersion: MCP_DEFAULT_VERSION,
    });
    options?.signal?.throwIfAborted();
    if (response.status !== 200) throw new Error("Transporte MCP indisponível.");
    const message = Schema.decodeUnknownSync(rpc)(JSON.parse(JSON.stringify(response.body)));
    if (message.id !== id) throw new Error("Resposta MCP incompatível.");
    return message.result;
  };
  let ready: Promise<readonly (typeof descriptor.Type)[]> | undefined;
  const listTools = (options?: ClinicalEvaluateOptions) => {
    options?.signal?.throwIfAborted();
    ready ??= (async () => {
      Schema.decodeUnknownSync(handshake)(
        await request("initialize", {
          protocolVersion: MCP_DEFAULT_VERSION,
          capabilities: {},
          clientInfo: { name: "pluma-internal", version: "1" },
        }),
      );
      await handler(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), {
        protocolVersion: MCP_DEFAULT_VERSION,
      });
      return Schema.decodeUnknownSync(catalog)(await request("tools/list", {})).tools;
    })().catch((error) => {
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
      const name = calculatorToolName(calculatorId);
      const tools = await listTools(options);
      if (!tools.some((tool) => tool.name === name))
        throw new Error("Calculadora ausente no catálogo MCP.");
      const output = Schema.decodeUnknownSync(callResult)(
        await request("tools/call", { name, arguments: input }, options),
      );
      const envelope = Schema.decodeUnknownSync(leanEnvelopeSchema)(output.structuredContent);
      if (envelope.calculatorId !== calculatorId || output.isError === envelope.ok)
        throw new Error("Resultado MCP incompatível.");
      return { ...envelope, engineRuntime: "lean-native" };
    },
  };
}
export type LocalMedCalcMcpClient = ReturnType<typeof createLocalMedCalcMcpClient>;
