import { createHash } from "node:crypto";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { Schema } from "effect";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { parseAccept } from "hono/utils/accept";
import explorer from "./docs.html.txt" with { type: "text" };
import { getCalculator, priorityCalculators } from "@pluma/medcalc-core/registry";

import type {
  LeanCatalogResponse,
  LeanEngineEnvelope,
  NativeClinicalEngineAdapter,
} from "@pluma/medcalc-core/lean/index";
import {
  evaluateLeanJson,
  getLeanCalculatorSpec,
  getLeanCatalog,
  getLeanEngineInfo,
} from "@pluma/medcalc-core/lean/index";
import { LeanNativeQueueFullError, LeanNativeRpcError } from "@pluma/medcalc-core/lean/native";
import { withAbort } from "@pluma/medcalc-core/lean/withAbort";

import { isJsonObject, parseExactJson } from "@pluma/medcalc-core/mcp/json";
import { createMedCalcMcpHandler } from "@pluma/medcalc-core/mcp/handler";
import {
  API_VERSION,
  MCP_LEGACY_BATCH_VERSION,
  supportsMcpHttpVersion,
} from "@pluma/medcalc-core/mcp/version";
import { BATCH_MAX_ITEMS, buildMcpToolsResponse, buildOpenApiSpec } from "./openapi";

export { API_VERSION } from "@pluma/medcalc-core/mcp/version";

const MAX_BODY_BYTES = 64 * 1024;
const decodeBatch = Schema.decodeUnknownResult(
  Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        id: Schema.optional(Schema.String),
        calculatorId: Schema.String,
        input: Schema.Unknown.pipe(Schema.refine(isJsonObject)),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(BATCH_MAX_ITEMS)),
  }),
  { onExcessProperty: "error" },
);
const noStoreHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

function routingMetadata(id: string) {
  const entry = getCalculator(id);
  return { priority: entry?.priority ?? false, clinicalTriggers: entry?.clinicalTriggers ?? [] };
}

async function readBodyWithinLimit(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    void request.body?.cancel().catch(() => {});
    return null;
  }
  if (!request.body) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      // eslint-disable-next-line no-await-in-loop -- Decode chunks in order and enforce the body limit before the next read.
      const { done, value } = await withAbort(reader.read(), request.signal);
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) return null;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return serializedJsonResponse(JSON.stringify(body), status);
}

function serializedJsonResponse(
  body: string,
  status = 200,
  cacheControl = "no-store",
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...noStoreHeaders,
      "cache-control": cacheControl,
      ...extraHeaders,
    },
  });
}

function requestError(code: string, reason: string, status: number): Response {
  return jsonResponse({ ok: false, apiVersion: API_VERSION, code, reason }, status);
}

async function readJsonRequest(request: Request): Promise<string | Response> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    return requestError("UNSUPPORTED_MEDIA_TYPE", "Use Content-Type: application/json.", 415);
  }
  const body = await readBodyWithinLimit(request);
  request.signal.throwIfAborted();
  return body ?? requestError("PAYLOAD_TOO_LARGE", "Payload excede o limite de 64 KiB.", 413);
}

function evaluationStatus(envelope: LeanEngineEnvelope<unknown>): number {
  if (envelope.ok) return 200;
  if (envelope.code === "UNKNOWN_CALCULATOR") return 404;
  return envelope.code === "INVALID_JSON" ? 400 : 422;
}

type DiscoveryPath = "/api/medcalc/calculators" | "/openapi" | "/api/medcalc/tools";
type EncodedDiscovery = {
  readonly identity: Uint8Array<ArrayBuffer>;
  readonly br: Uint8Array<ArrayBuffer>;
  readonly gzip: Uint8Array<ArrayBuffer>;
  readonly etag: string;
};

function negotiateDiscoveryEncoding(header: string | null): "br" | "gzip" | "identity" {
  if (!header) return "identity";
  const weights = new Map(parseAccept(header).map(({ type, q }) => [type.toLowerCase(), q]));
  const wildcard = weights.get("*");
  const br = weights.get("br") ?? wildcard ?? 0;
  const gzip = weights.get("gzip") ?? wildcard ?? 0;
  const identity = weights.get("identity") ?? (wildcard === 0 ? 0 : 0.001);
  if (br > 0 && br >= gzip && br >= identity) return "br";
  if (gzip > 0 && gzip >= identity) return "gzip";
  return "identity";
}

function encodeDiscovery(body: string): EncodedDiscovery {
  const identity = new TextEncoder().encode(body);
  const etag = `W/"${createHash("sha256").update(identity).digest("base64url").slice(0, 16)}"`;
  let br: Uint8Array<ArrayBuffer> | undefined;
  let gzip: Uint8Array<ArrayBuffer> | undefined;
  return {
    identity,
    etag,
    get br() {
      return (br ??= new Uint8Array(
        brotliCompressSync(identity, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }),
      ));
    },
    get gzip() {
      return (gzip ??= new Uint8Array(Bun.gzipSync(identity)));
    },
  };
}

function createMedCalcApiHandler(adapter: NativeClinicalEngineAdapter) {
  const handleMcp = createMedCalcMcpHandler(adapter);
  const discoveryCache = new WeakMap<
    LeanCatalogResponse,
    Partial<Record<DiscoveryPath, EncodedDiscovery>>
  >();
  let cachedCatalog: LeanCatalogResponse | undefined;
  let cachedSpecsById: ReadonlyMap<string, LeanCatalogResponse["calculators"][number]> | undefined;

  async function loadCatalogAndSpecs(options: { readonly signal: AbortSignal }) {
    const catalog = await getLeanCatalog(options, adapter);
    if (cachedCatalog !== catalog) {
      cachedCatalog = catalog;
      cachedSpecsById = new Map(catalog.calculators.map((entry) => [entry.id, entry]));
    }
    return { catalog, specsById: cachedSpecsById! };
  }

  function serializeDiscovery(catalog: LeanCatalogResponse, route: DiscoveryPath): string {
    switch (route) {
      case "/api/medcalc/calculators":
        return JSON.stringify({
          apiVersion: API_VERSION,
          engineVersion: catalog.engineVersion,
          engineRuntime: adapter.runtime,
          count: catalog.count,
          calculators: catalog.calculators.map((entry) => ({
            ...entry,
            ...routingMetadata(entry.id),
          })),
        });
      case "/openapi":
        return JSON.stringify(buildOpenApiSpec(catalog, API_VERSION));
      case "/api/medcalc/tools":
        return JSON.stringify(buildMcpToolsResponse(catalog, API_VERSION));
    }
    throw new Error("Rota de descoberta clínica desconhecida.");
  }

  return async function handleRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const options = { signal: request.signal };

    if (pathname === "/mcp") {
      if (request.method !== "POST") {
        return new Response(null, {
          status: 405,
          headers: { ...noStoreHeaders, allow: "POST, OPTIONS" },
        });
      }

      try {
        request.signal.throwIfAborted();
        const protocolVersion =
          request.headers.get("mcp-protocol-version") ?? MCP_LEGACY_BATCH_VERSION;
        if (!supportsMcpHttpVersion(protocolVersion)) {
          return requestError(
            "UNSUPPORTED_MCP_VERSION",
            "Versão do protocolo MCP não suportada.",
            400,
          );
        }
        const body = await readJsonRequest(request);
        if (body instanceof Response) return body;
        const result = await handleMcp(body, { ...options, protocolVersion });
        request.signal.throwIfAborted();
        return result.body === null
          ? new Response(null, { status: result.status, headers: noStoreHeaders })
          : jsonResponse(result.body, result.status);
      } catch (error: unknown) {
        return engineErrorResponse(request, error);
      }
    }

    try {
      request.signal.throwIfAborted();

      if (request.method === "GET" && pathname === "/api/medcalc/docs") {
        return new Response(explorer, {
          headers: {
            ...noStoreHeaders,
            "content-type": "text/html; charset=utf-8",
            "content-security-policy":
              "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
          },
        });
      }

      if (request.method === "GET" && pathname === "/api/medcalc/health") {
        const info = await getLeanEngineInfo(options, adapter);
        return jsonResponse({
          status: "ok",
          apiVersion: API_VERSION,
          engineVersion: info.engineVersion,
          engineRuntime: info.engineRuntime,
          calculatorsCount: info.calculatorsCount,
        });
      }

      if (
        request.method === "GET" &&
        (pathname === "/api/medcalc/calculators" ||
          pathname === "/openapi" ||
          pathname === "/api/medcalc/tools")
      ) {
        const { catalog } = await loadCatalogAndSpecs(options);
        let bodies = discoveryCache.get(catalog);
        if (!bodies) {
          bodies = {};
          discoveryCache.set(catalog, bodies);
        }
        const encoded = (bodies[pathname] ??= encodeDiscovery(
          serializeDiscovery(catalog, pathname),
        ));
        const cacheControl = "public, max-age=300";
        const ifNoneMatch = request.headers.get("if-none-match");
        if (ifNoneMatch && ifNoneMatch.split(",").some((tag) => tag.trim() === encoded.etag)) {
          return new Response(null, {
            status: 304,
            headers: {
              ...noStoreHeaders,
              "cache-control": cacheControl,
              etag: encoded.etag,
              vary: "Accept-Encoding",
            },
          });
        }
        const encoding = negotiateDiscoveryEncoding(request.headers.get("accept-encoding"));
        const payload = encoded[encoding];
        return new Response(payload, {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            ...noStoreHeaders,
            "cache-control": cacheControl,
            etag: encoded.etag,
            vary: "Accept-Encoding",
            ...(encoding !== "identity" ? { "content-encoding": encoding } : {}),
          },
        });
      }

      if (request.method === "GET" && pathname === "/api/medcalc/priority") {
        return jsonResponse({
          apiVersion: API_VERSION,
          calculators: priorityCalculators.map(({ id, clinicalTriggers }) => ({
            id,
            clinicalTriggers,
          })),
        });
      }

      const specMatch = /^\/api\/medcalc\/calculators\/([a-z0-9-]+)$/.exec(pathname);
      if (request.method === "GET" && specMatch) {
        const calculatorId = specMatch[1];
        let entry: LeanCatalogResponse["calculators"][number] | null = null;
        if (calculatorId) {
          const { specsById } = await loadCatalogAndSpecs(options);
          entry =
            specsById.get(calculatorId) ??
            (await getLeanCalculatorSpec(calculatorId, options, adapter));
        }
        if (!entry) {
          return jsonResponse(
            {
              ok: false,
              apiVersion: API_VERSION,
              code: "UNKNOWN_CALCULATOR",
              reason: `Calculadora não encontrada: ${calculatorId ?? ""}`,
            },
            404,
          );
        }
        return jsonResponse({
          ok: true,
          apiVersion: API_VERSION,
          engineRuntime: adapter.runtime,
          calculator: { ...entry, ...routingMetadata(entry.id) },
        });
      }

      if (request.method === "POST" && pathname === "/api/medcalc/evaluate/batch") {
        const body = await readJsonRequest(request);
        if (body instanceof Response) return body;

        let input: unknown;
        try {
          input = parseExactJson(body);
        } catch {
          return requestError("INVALID_JSON", "Corpo JSON inválido.", 400);
        }
        const batch = decodeBatch(input);
        if (batch._tag === "Failure") {
          return requestError(
            "INVALID_INPUT",
            "Envie de 1 a 25 itens com calculatorId e input do tipo objeto.",
            400,
          );
        }

        let overloadedError: LeanNativeQueueFullError | undefined;
        const results = await Promise.all(
          batch.success.items.map(async ({ id, calculatorId, input: inputLocal }, index) => {
            const identified = { index, ...(id !== undefined && { id }) };
            try {
              const envelope = await evaluateLeanJson(
                calculatorId,
                JSON.stringify(inputLocal),
                options,
                adapter,
              );
              return { ...identified, ...envelope, status: evaluationStatus(envelope) };
            } catch (error: unknown) {
              request.signal.throwIfAborted();
              if (error instanceof LeanNativeQueueFullError) {
                overloadedError ??= error;
                return {
                  ...identified,
                  calculatorId,
                  status: 503,
                  ok: false as const,
                  apiVersion: API_VERSION,
                  code: "ENGINE_OVERLOADED",
                  reason: error.reason,
                };
              }
              logEngineError(request, error);
              return { ...identified, calculatorId, status: 500, ...engineFailure };
            }
          }),
        );
        request.signal.throwIfAborted();
        if (overloadedError) return engineErrorResponse(request, overloadedError);
        return jsonResponse({
          ok: true,
          apiVersion: API_VERSION,
          engineRuntime: adapter.runtime,
          count: results.length,
          results,
        });
      }

      const evalMatch = /^\/api\/medcalc\/calculators\/([a-z0-9-]+)\/evaluate$/.exec(pathname);
      const calculatorId = evalMatch?.[1];
      if (request.method === "POST" && calculatorId) {
        const body = await readJsonRequest(request);
        if (body instanceof Response) return body;

        let input: unknown;
        try {
          input = parseExactJson(body);
        } catch {
          return requestError("INVALID_JSON", "Corpo JSON inválido.", 400);
        }

        if (!isJsonObject(input)) {
          return requestError("INVALID_INPUT", "O corpo JSON deve ser um objeto.", 400);
        }

        const envelope = await evaluateLeanJson(calculatorId, body, options, adapter);
        return jsonResponse({ apiVersion: API_VERSION, ...envelope }, evaluationStatus(envelope));
      }

      return jsonResponse(
        {
          ok: false,
          apiVersion: API_VERSION,
          code: "NOT_FOUND",
          reason: "Endpoint não encontrado. Consulte /openapi.",
        },
        404,
      );
    } catch (error: unknown) {
      return engineErrorResponse(request, error);
    }
  };
}

const engineFailure = {
  ok: false,
  apiVersion: API_VERSION,
  code: "ENGINE_ERROR",
  reason: "Falha interna no núcleo clínico.",
};

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function logEngineError(request: Request, error: unknown): void {
  const failure =
    error instanceof LeanNativeRpcError && /^[A-Z_]{1,64}$/.test(error.code)
      ? error.code
      : "ENGINE_ERROR";
  const operation = request.method === "POST" ? "evaluate" : "read";
  process.stderr.write(`Falha em operação do núcleo clínico (${operation}, ${failure}).\n`);
}

function engineErrorResponse(request: Request, error: unknown): Response {
  if (request.signal.aborted || isAbortError(error)) {
    return requestError("REQUEST_CANCELLED", "Avaliação clínica cancelada.", 499);
  }
  logEngineError(request, error);
  if (error instanceof LeanNativeQueueFullError) {
    return serializedJsonResponse(
      JSON.stringify({
        ok: false,
        apiVersion: API_VERSION,
        code: "ENGINE_OVERLOADED",
        reason: error.reason,
      }),
      503,
      "no-store",
      { "retry-after": "1" },
    );
  }
  return jsonResponse(engineFailure, 500);
}

export function createMedCalcRoutes(
  getAdapter: () => Promise<NativeClinicalEngineAdapter>,
  mcpOrigin = process.env["MEDCALC_MCP_ORIGIN"],
  allowedOrigins?: ReadonlySet<string>,
) {
  const app = new Hono();
  const mcpPaths = ["/mcp", "/mcp/"];
  const openapiPaths = ["/openapi", "/openapi/"];
  const paths = ["/api/medcalc/*", ...openapiPaths, ...mcpPaths];
  function allowedMcpOrigin(origin: string, requestUrl: string) {
    return origin === mcpOrigin || origin === new URL(requestUrl).origin;
  }
  for (const path of mcpPaths) {
    app.use(path, async (c, next) => {
      const origin = c.req.header("origin");
      if (origin !== undefined && !allowedMcpOrigin(origin, c.req.url)) {
        c.header("Vary", "Origin");
        return requestError("INVALID_ORIGIN", "Origem MCP não permitida.", 403);
      }
      return next();
    });
    app.use(
      path,
      cors({
        origin: (origin, c) => (allowedMcpOrigin(origin, c.req.url) ? origin : null),
        allowMethods: ["POST", "OPTIONS"],
        allowHeaders: ["Content-Type", "MCP-Protocol-Version"],
      }),
    );
  }
  const publicCors = allowedOrigins
    ? cors({
        origin: (origin) => (allowedOrigins.has(origin) ? origin : null),
        credentials: true,
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: ["Content-Type"],
      })
    : cors({
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: ["Content-Type"],
      });
  app.use("/api/medcalc/*", publicCors);
  for (const path of openapiPaths) app.use(path, publicCors);
  const limit = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => requestError("PAYLOAD_TOO_LARGE", "Payload excede o limite de 64 KiB.", 413),
  });
  for (const path of paths) app.use(path, limit);
  let handlerPromise: Promise<ReturnType<typeof createMedCalcApiHandler>> | undefined;
  app.on(["GET", "POST", "DELETE", "PUT", "PATCH"], paths, async (c) => {
    handlerPromise ??= getAdapter()
      .then(createMedCalcApiHandler)
      .catch((error: unknown) => {
        handlerPromise = undefined;
        throw error;
      });
    const handler = await handlerPromise;
    return handler(c.req.raw);
  });
  return app;
}
