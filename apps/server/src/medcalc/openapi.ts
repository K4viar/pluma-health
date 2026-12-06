import { toJsonSchema } from "@medsuite/contracts/schema-export";
import { publicInstrumentDocSchema } from "@medsuite/medcalc-core/registry/documentationTypes";
import type { LeanCatalogResponse } from "@medsuite/medcalc-core/lean/index";
import {
  MCP_BATCH_MAX_ITEMS,
  MCP_HTTP_VERSIONS,
  MCP_LEGACY_BATCH_VERSION,
} from "@medsuite/medcalc-core/mcp/version";

import { buildMcpToolsResponse } from "@medsuite/medcalc-core/mcp/catalog";
export { buildMcpToolsResponse };

type JsonSchema = Record<string, unknown>;

const apiBase = "/api/medcalc";
const calculatorsPath = `${apiBase}/calculators`;
const mcpPath = "/mcp";
export const BATCH_MAX_ITEMS = 25;
const jsonMediaType = "application/json";
const string = { type: "string" };
const integer = { type: "integer" };
const positive = { type: "boolean", const: true };
const negative = { type: "boolean", const: false };
const strings = { type: "array", items: string };
const runtime = { type: "string", enum: ["lean-native"] };

function object(
  required: Record<string, JsonSchema>,
  optional?: Record<string, JsonSchema>,
): JsonSchema {
  return {
    type: "object",
    required: Object.keys(required),
    properties: { ...required, ...optional },
  };
}

function array(items: JsonSchema): JsonSchema {
  return { type: "array", items };
}

function ref(name: string): JsonSchema {
  return { $ref: `#/components/schemas/${name}` };
}

function json(description: string, schema: JsonSchema) {
  return { description, content: { [jsonMediaType]: { schema } } };
}

const apiFields = { apiVersion: string };
const engineFields = { engineVersion: string, engineRuntime: runtime };
const evaluationFields = {
  ...apiFields,
  ...engineFields,
  calculatorId: string,
  clinicalVersion: string,
};
const failureFields = { ok: negative, code: string, reason: string };
const fieldErrors = { type: "object", additionalProperties: string };
const batchResultFields = {
  ...engineFields,
  calculatorId: string,
  clinicalVersion: string,
  index: { type: "integer", minimum: 0 },
};
const rpcFields = { jsonrpc: { const: "2.0" } };
const rpcId = {
  type: ["string", "integer"],
  description: "String ou número com valor inteiro, inclusive em notação decimal ou exponencial.",
};
const rpcResult = { type: "object" };
const rpcError = object({ code: integer, message: string }, { data: {} });
const rpcSuccess = object({ ...rpcFields, id: rpcId, result: rpcResult });
const rpcFailure = object({ ...rpcFields, id: rpcId, error: rpcError });
const mcpMessage = { oneOf: [ref("McpRequest"), ref("McpClientResponse")] };
const mcpBatch = { ...array(mcpMessage), minItems: 1, maxItems: MCP_BATCH_MAX_ITEMS };

const schemas = {
  HttpError: object({ ...apiFields, ...failureFields }),
  EvaluationError: object(
    { ...evaluationFields, ...failureFields },
    {
      fieldErrors,
    },
  ),
  BatchEvaluationRequest: {
    ...object({
      items: {
        ...array({
          ...object({ calculatorId: string, input: { type: "object" } }, { id: string }),
          additionalProperties: false,
        }),
        minItems: 1,
        maxItems: BATCH_MAX_ITEMS,
      },
    }),
    additionalProperties: false,
  },
  BatchEvaluationResponse: object({
    ...apiFields,
    engineRuntime: runtime,
    ok: positive,
    count: integer,
    results: array({
      oneOf: [
        object(
          {
            ...batchResultFields,
            status: { const: 200 },
            ok: positive,
            verification: ref("VerificationReport"),
            value: {},
          },
          { id: string },
        ),
        object(
          {
            ...batchResultFields,
            ...failureFields,
            status: { type: "integer", enum: [400, 404, 422] },
          },
          { id: string, fieldErrors },
        ),
        object(
          {
            ...apiFields,
            ...failureFields,
            code: { const: "ENGINE_ERROR" },
            calculatorId: string,
            index: batchResultFields.index,
            status: { const: 500 },
          },
          { id: string },
        ),
      ],
    }),
  }),
  McpRequest: {
    ...object({ ...rpcFields, method: string }, { id: rpcId, params: { type: "object" } }),
    not: { anyOf: [{ required: ["result"] }, { required: ["error"] }] },
  },
  McpClientResponse: {
    oneOf: [
      { ...rpcSuccess, not: { anyOf: [{ required: ["method"] }, { required: ["error"] }] } },
      { ...rpcFailure, not: { anyOf: [{ required: ["method"] }, { required: ["result"] }] } },
    ],
  },
  McpResponse: {
    oneOf: [
      rpcSuccess,
      object({ ...rpcFields, id: { anyOf: [rpcId, { type: "null" }] }, error: rpcError }),
    ],
  },
  VerificationReport: object({
    status: { type: "string", enum: ["compiled-only", "partially-verified", "domain-verified"] },
    provenProperties: strings,
    unverifiedScope: strings,
  }),
  EvidenceSource: object(
    { id: string, citation: string, url: string, version: string },
    {
      artifact: object({ path: string, sha256: { type: "string", pattern: "^[a-fA-F0-9]{64}$" } }),
    },
  ),
  EvidenceLink: object({ sourceId: string, locator: string }),
  EvidenceClaim: object({
    id: string,
    kind: {
      type: "string",
      enum: ["formula", "domain", "classification", "recommendation", "implementation"],
    },
    statement: string,
    sources: array(ref("EvidenceLink")),
    declarations: strings,
    theorems: strings,
    support: {
      type: "string",
      enum: ["source-verified", "repository-documented", "unverified", "project-decision"],
      description:
        "Estado da conferência da fonte; não certifica validade clínica nem substitui as provas Lean.",
    },
    notes: string,
  }),
  PublicInstrumentDoc: toJsonSchema(publicInstrumentDocSchema, { target: "jsonSchema2020-12" }),
  ScientificEvidence: object(
    { sources: array(ref("EvidenceSource")), claims: array(ref("EvidenceClaim")) },
    { publicDocs: array(ref("PublicInstrumentDoc")) },
  ),
  ScoreBand: object(
    {
      key: string,
      label: string,
      min: integer,
      max: integer,
      tone: {
        type: "string",
        enum: ["neutral", "sage", "periwinkle", "rose", "warning", "danger", "info", "success"],
      },
    },
    { shortLabel: string },
  ),
  ClinicalTrigger: object({
    description: string,
    keywords: strings,
    contexts: strings,
    vitals: strings,
    labs: strings,
  }),
  Calculator: object(
    {
      id: string,
      name: string,
      category: string,
      description: string,
      clinicalVersion: string,
      engineVersion: string,
      verification: ref("VerificationReport"),
      evidence: ref("ScientificEvidence"),
      references: strings,
      inputSchema: { type: "object" },
      resultSchema: { type: "object" },
      priority: { type: "boolean" },
      clinicalTriggers: array(ref("ClinicalTrigger")),
    },
    { scoreBands: array(ref("ScoreBand")) },
  ),
  Tool: object({
    name: string,
    title: string,
    description: string,
    calculatorId: string,
    clinicalVersion: string,
    category: string,
    inputSchema: object({ type: { const: "object" } }),
    resultSchema: { type: "object" },
    annotations: object({
      readOnlyHint: positive,
      idempotentHint: positive,
      openWorldHint: negative,
    }),
  }),
};

export function buildOpenApiSpec(catalog: LeanCatalogResponse, apiVersion: string) {
  const internalError = json("Erro no núcleo clínico", ref("HttpError"));
  const cancelled = json("Requisição cancelada", ref("HttpError"));
  const paths: Record<string, unknown> = {
    [`${apiBase}/health`]: {
      get: {
        summary: "Status do serviço e do motor clínico Lean nativo",
        operationId: "getHealth",
        responses: {
          "200": json(
            "Serviço disponível e núcleo Lean respondendo",
            object({
              ...apiFields,
              ...engineFields,
              status: { type: "string", const: "ok" },
              calculatorsCount: integer,
            }),
          ),
          "499": cancelled,
          "500": internalError,
        },
      },
    },
    [calculatorsPath]: {
      get: {
        summary: "Lista as calculadoras disponíveis no núcleo clínico Lean 4",
        operationId: "listCalculators",
        responses: {
          "200": json(
            "Catálogo de calculadoras e seus contratos",
            object({
              ...apiFields,
              ...engineFields,
              count: integer,
              calculators: array(ref("Calculator")),
            }),
          ),
          "499": cancelled,
          "500": internalError,
        },
      },
    },
    [`${calculatorsPath}/{id}`]: {
      get: {
        summary: "Descritor detalhado de uma calculadora clínica",
        operationId: "getCalculator",
        parameters: [{ name: "id", in: "path", required: true, schema: string }],
        responses: {
          "200": json(
            "Especificação da calculadora",
            object({
              ...apiFields,
              ok: positive,
              engineRuntime: runtime,
              calculator: ref("Calculator"),
            }),
          ),
          "404": json("Calculadora não encontrada", ref("HttpError")),
          "499": cancelled,
          "500": internalError,
        },
      },
    },
    [`${apiBase}/priority`]: {
      get: {
        summary: "Lista os gatilhos clínicos das calculadoras prioritárias",
        operationId: "listPriorityCalculators",
        responses: {
          "200": json(
            "Gatilhos para seleção de calculadoras",
            object({
              ...apiFields,
              calculators: array(
                object({ id: string, clinicalTriggers: array(ref("ClinicalTrigger")) }),
              ),
            }),
          ),
        },
      },
    },
    [`${apiBase}/tools`]: {
      get: {
        summary: "Lista descritores de ferramentas para descoberta por agentes de IA",
        operationId: "listAiTools",
        responses: {
          "200": json(
            "Ferramentas e schemas de entrada e resultado",
            object({
              ...apiFields,
              engineVersion: string,
              protocolCompatibility: string,
              tools: array(ref("Tool")),
            }),
          ),
          "499": cancelled,
          "500": internalError,
        },
      },
    },
    [`${apiBase}/evaluate/batch`]: {
      post: {
        summary: "Avalia até 25 conjuntos de entradas em paralelo",
        description:
          "Aceita até 64 KiB. Os resultados preservam a ordem de envio e incluem o status de cada item.",
        operationId: "evaluateBatch",
        requestBody: {
          required: true,
          content: { [jsonMediaType]: { schema: ref("BatchEvaluationRequest") } },
        },
        responses: {
          "200": json(
            "Resultados por item, incluindo erros clínicos ou falhas do núcleo",
            ref("BatchEvaluationResponse"),
          ),
          "400": json("Corpo JSON malformado ou lote inválido", ref("HttpError")),
          "413": json("Limite de tamanho do lote excedido", ref("HttpError")),
          "415": json("Tipo de conteúdo não aceito", ref("HttpError")),
          "499": cancelled,
          "500": internalError,
        },
      },
    },
    [mcpPath]: {
      post: {
        summary: "Executa o protocolo MCP sobre HTTP",
        description: `Aceita JSON-RPC 2.0 até 64 KiB. Métodos disponíveis: initialize, ping, tools/list e tools/call. Apenas a versão ${MCP_LEGACY_BATCH_VERSION} aceita lotes, com até ${MCP_BATCH_MAX_ITEMS} mensagens. Na ausência do cabeçalho, o transporte usa ${MCP_LEGACY_BATCH_VERSION}.`,
        operationId: "callMcp",
        parameters: [
          {
            name: "MCP-Protocol-Version",
            in: "header",
            schema: { ...string, enum: MCP_HTTP_VERSIONS },
          },
        ],
        requestBody: {
          required: true,
          content: {
            [jsonMediaType]: {
              schema: { oneOf: [...mcpMessage.oneOf, mcpBatch] },
            },
          },
        },
        responses: {
          "200": json("Resposta JSON-RPC", {
            oneOf: [
              ref("McpResponse"),
              { ...array(ref("McpResponse")), minItems: 1, maxItems: MCP_BATCH_MAX_ITEMS },
            ],
          }),
          "202": { description: "Notificação ou resposta JSON-RPC aceita sem corpo" },
          "400": json("Versão inválida, lote não permitido ou resposta JSON-RPC inválida", {
            oneOf: [ref("HttpError"), ref("McpResponse")],
          }),
          "403": json("Origem não permitida", ref("HttpError")),
          "413": json("Limite de tamanho da solicitação excedido", ref("HttpError")),
          "415": json("Tipo de conteúdo não aceito", ref("HttpError")),
          "499": cancelled,
          "500": internalError,
        },
      },
    },
  };

  for (const calc of catalog.calculators) {
    paths[`${calculatorsPath}/${calc.id}/evaluate`] = {
      post: {
        summary: `Avaliar ${calc.name} (v${calc.clinicalVersion})`,
        description: calc.description,
        operationId: `evaluate_${calc.id.replaceAll("-", "_")}`,
        tags: [calc.category],
        requestBody: { required: true, content: { [jsonMediaType]: { schema: calc.inputSchema } } },
        responses: {
          "200": json(
            "Resultado clínico estruturado",
            object({
              ...evaluationFields,
              ok: positive,
              calculatorId: { type: "string", const: calc.id },
              verification: ref("VerificationReport"),
              value: calc.resultSchema,
            }),
          ),
          "400": json("Corpo JSON malformado ou diferente de um objeto", ref("HttpError")),
          "404": json("Calculadora não encontrada", ref("EvaluationError")),
          "413": json("Limite de tamanho da entrada excedido", ref("HttpError")),
          "415": json("Tipo de conteúdo não aceito", ref("HttpError")),
          "422": json(
            "Entrada inválida, instrumento inaplicável ou resultado numérico inválido",
            ref("EvaluationError"),
          ),
          "499": cancelled,
          "500": internalError,
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "MedCalc Clinical Core API",
      version: apiVersion,
      description:
        "API HTTP de calculadoras clínicas executadas em Lean 4. Cada chave deve ser única dentro do seu objeto JSON. A avaliação preserva os decimais enviados. A API não registra as entradas clínicas.",
    },
    components: { schemas },
    paths,
  };
}
