import {
  evaluateLeanEnvelope,
  getLeanCatalog,
  type ClinicalEvaluateOptions,
  type ClinicalEngineAdapter,
} from "../lean/index";

import { isJsonObject, parseExactJson, type RawJson } from "./json";
import { buildMcpToolsResponse } from "./catalog";
import {
  API_VERSION,
  MCP_BATCH_MAX_ITEMS,
  MCP_DEFAULT_VERSION,
  MCP_LEGACY_BATCH_VERSION,
  supportsMcpHttpVersion,
} from "./version";

type RpcId = string | RawJson;

function isRpcInteger(value: unknown): value is RawJson {
  if (!JSON.isRawJSON(value)) return false;
  const match = /^-?([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(value.rawJSON);
  if (!match) return false;

  const [, whole = "", fraction = "", exponent = "0"] = match;
  const digits = whole + fraction;
  let significantLength = digits.length;
  while (significantLength > 0 && digits[significantLength - 1] === "0") significantLength--;

  return significantLength === 0 || Number(exponent) >= significantLength - whole.length;
}

function isRpcId(id: unknown): id is RpcId {
  return typeof id === "string" || isRpcInteger(id);
}

const errorMessages = {
  [-32700]: "Parse error",
  [-32600]: "Invalid Request",
  [-32601]: "Method not found",
  [-32602]: "Invalid params",
  [-32603]: "Internal error",
};

function rpcError(
  id: RpcId | null,
  code: keyof typeof errorMessages,
  message = errorMessages[code],
) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export function createMedCalcMcpHandler(adapter?: ClinicalEngineAdapter) {
  const toolsByCatalog = new WeakMap<
    Awaited<ReturnType<typeof getLeanCatalog>>,
    ReturnType<typeof buildMcpToolsResponse>["tools"]
  >();

  async function getTools(options: ClinicalEvaluateOptions) {
    const catalog = await getLeanCatalog(options, adapter);
    let tools = toolsByCatalog.get(catalog);
    if (!tools) {
      tools = buildMcpToolsResponse(catalog, API_VERSION).tools;
      toolsByCatalog.set(catalog, tools);
    }
    return tools;
  }

  async function handleMessage(
    message: unknown,
    options: ClinicalEvaluateOptions,
    stringIds: WeakMap<object, string>,
  ) {
    if (!isJsonObject(message) || message["jsonrpc"] !== "2.0") return rpcError(null, -32600);
    const { id: submittedId, method, params, result, error } = message;
    if (method === undefined && isRpcId(submittedId)) {
      if (
        (isJsonObject(result) && error === undefined) ||
        (result === undefined &&
          isJsonObject(error) &&
          isRpcInteger(error["code"]) &&
          typeof error["message"] === "string")
      ) {
        return null;
      }
    }
    if (typeof method !== "string" || result !== undefined || error !== undefined)
      return rpcError(null, -32600);
    if (submittedId === undefined) return null;
    if (!isRpcId(submittedId)) return rpcError(null, -32600);

    const stringSource = stringIds.get(message);
    const id = stringSource === undefined ? submittedId : JSON.rawJSON(stringSource);
    const reply = (resultLocal: unknown) => ({ jsonrpc: "2.0", id, result: resultLocal });
    if (params !== undefined && !isJsonObject(params)) return rpcError(id, -32602);

    try {
      switch (method) {
        case "initialize": {
          const requested = params?.["protocolVersion"];
          if (typeof requested !== "string") return rpcError(id, -32602);
          const supported = supportsMcpHttpVersion(requested);
          const protocolVersion = supported ? requested : MCP_DEFAULT_VERSION;
          return reply({
            protocolVersion,
            serverInfo: { name: "medcalc-lean", version: API_VERSION },
            capabilities: { tools: { listChanged: false } },
          });
        }
        case "ping":
          return reply({});
        case "tools/list": {
          if (params?.["cursor"] !== undefined) return rpcError(id, -32602);
          const tools = await getTools(options);
          return reply({
            tools: tools.map(({ name, title, description, inputSchema, annotations }) => ({
              name,
              title,
              description,
              inputSchema,
              annotations,
            })),
          });
        }
        case "tools/call": {
          const name = params?.["name"];
          const args = params?.["arguments"];
          if (typeof name !== "string" || (args !== undefined && !isJsonObject(args)))
            return rpcError(id, -32602);
          const tools = await getTools(options);
          const tool = tools.find((entry) => entry.name === name);
          if (!tool) return rpcError(id, -32602, "Unknown tool");
          const envelope = await evaluateLeanEnvelope(
            tool.calculatorId,
            args ?? {},
            { ...options, expectedClinicalVersion: tool.clinicalVersion },
            adapter,
          );
          return reply({
            content: [{ type: "text", text: JSON.stringify(envelope) }],
            structuredContent: envelope,
            isError: !envelope.ok,
          });
        }
        default:
          return rpcError(id, -32601);
      }
    } catch {
      return rpcError(id, -32603);
    }
  }

  return async function handleMcp(
    body: string,
    options: ClinicalEvaluateOptions & { protocolVersion?: string } = {},
  ) {
    const protocolVersion = options.protocolVersion ?? MCP_LEGACY_BATCH_VERSION;
    let message: unknown;
    const stringIds = new WeakMap<object, string>();
    try {
      message = parseExactJson(body, (holder, key, source) => {
        if (key === "id") stringIds.set(holder, source);
      });
    } catch {
      return { status: 200, body: rpcError(null, -32700) };
    }

    if (!Array.isArray(message)) {
      const response = await handleMessage(message, options, stringIds);
      const isResponseEnvelope =
        isJsonObject(message) &&
        !Object.hasOwn(message, "method") &&
        (Object.hasOwn(message, "result") || Object.hasOwn(message, "error"));
      return { status: response === null ? 202 : isResponseEnvelope ? 400 : 200, body: response };
    }
    if (
      protocolVersion !== MCP_LEGACY_BATCH_VERSION ||
      !message.length ||
      message.length > MCP_BATCH_MAX_ITEMS
    ) {
      return { status: 400, body: rpcError(null, -32600) };
    }
    const responses = await Promise.all(
      message.map((item: unknown) => handleMessage(item, options, stringIds)),
    );
    const replies = responses.filter((response) => response !== null);
    return replies.length ? { status: 200, body: replies } : { status: 202, body: null };
  };
}
