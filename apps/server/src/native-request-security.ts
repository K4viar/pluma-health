import { isOcrExtractionPath } from "./native-ocr-routes";
import type { Context, Hono } from "hono";
import { ocrMaxBytes } from "@pluma/contracts/ai/ocr";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { nativeRestoreUploadMaxBytes } from "@pluma/contracts/vault-jobs";
import { MedCalcService } from "@pluma/server-runtime/medcalc";
import { createMedCalcRoutes } from "./medcalc/app";
import type { CreateNativeAppInput } from "./native-app";
import { discoverServerEndpoints } from "./network-endpoints";
import { staticAssetCacheControl } from "./static-site";

function defaultResolveClientIp(c: Context): string | null {
  const env: unknown = c.env;
  if (env && typeof env === "object" && "requestIP" in env && typeof env.requestIP === "function") {
    const info: unknown = env.requestIP(c.req.raw);
    if (info && typeof info === "object" && "address" in info && typeof info.address === "string") {
      return info.address;
    }
  }
  return null;
}

function isLoopbackAddress(address: string | null): boolean {
  if (!address) return false;
  const normalized = address.trim().toLowerCase();
  return (
    normalized === "::1" ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.") ||
    normalized === "::ffff:127.0.0.1" ||
    normalized.startsWith("::ffff:127.")
  );
}

function isPublicCacheablePath(path: string): boolean {
  return (
    staticAssetCacheControl(path) !== "no-store" ||
    path === "/openapi" ||
    path === "/openapi/" ||
    path === "/api/medcalc/calculators" ||
    path === "/api/medcalc/tools"
  );
}

export function registerNativeRequestSecurity(
  app: Hono,
  input: CreateNativeAppInput,
  requireRemoteSession?: (c: Context) => Promise<unknown>,
) {
  const resolveClientIp = input.resolveClientIp ?? defaultResolveClientIp;
  const publicUrl = new URL(input.baseUrl);
  const webUrl = new URL(input.webOrigin);
  const origins = new Set([publicUrl.origin, webUrl.origin]);
  const hosts = new Set([publicUrl.host]);
  const loopback = ["127.0.0.1", "localhost", "[::1]"];
  const localOrigins = new Set<string>();
  const localHosts = new Set<string>();
  const isLoopbackClient = (c: Context) => {
    const origin = c.req.header("origin");
    return (
      isLoopbackAddress(resolveClientIp(c)) &&
      localHosts.has(c.req.header("host") ?? "") &&
      (!origin || localOrigins.has(origin)) &&
      ![
        "forwarded",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
        "cf-connecting-ip",
      ].some((header) => c.req.header(header) !== undefined)
    );
  };
  for (const url of [publicUrl, webUrl]) {
    if (!loopback.includes(url.hostname)) continue;
    for (const name of loopback) {
      const value = name + (url.port ? ":" + url.port : "");
      if (url === publicUrl) {
        hosts.add(value);
        localHosts.add(value);
      }
      localOrigins.add(url.protocol + "//" + value);
      origins.add(url.protocol + "//" + value);
    }
  }
  if (input.extraOrigins?.length) {
    const discovered = discoverServerEndpoints({
      baseUrl: input.baseUrl,
      extraOrigins: input.extraOrigins,
    });
    for (const host of discovered.authorizedHosts) hosts.add(host);
    for (const discoveredOrigin of discovered.authorizedOrigins) {
      origins.add(discoveredOrigin);
      const parsed = new URL(discoveredOrigin);
      if (loopback.includes(parsed.hostname)) {
        localOrigins.add(parsed.origin);
        localHosts.add(parsed.host);
      }
    }
  }
  const secureHosts = new Set(
    [...origins]
      .filter((origin) => origin.startsWith("https://"))
      .map((origin) => new URL(origin).host),
  );
  const secureCookie = (c: Context) => secureHosts.has(c.req.header("host") ?? "");

  app.use("*", async (c, next) => {
    // Hono merges headers prepared before next() over a returned Response when CORS
    // has accessed c.res. Make the decision on the final response, not a placeholder.
    try {
      await next();
    } finally {
      const { headers, status } = c.res;
      const allowPublic =
        (c.req.method === "GET" || c.req.method === "HEAD") &&
        (status === 200 || status === 304) &&
        isPublicCacheablePath(c.req.path) &&
        headers.get("Cache-Control")?.startsWith("public, ") &&
        !headers.has("Set-Cookie") &&
        !headers.get("Content-Type")?.toLowerCase().startsWith("text/event-stream");
      if (allowPublic) c.header("Pragma", undefined);
      else {
        c.header("Cache-Control", "no-store");
        c.header("Pragma", "no-cache");
      }
    }
  });
  app.use("*", async (c, next) => {
    if (!hosts.has(c.req.header("host") ?? "")) {
      return c.json({ ok: false, error: "Endereço de acesso não autorizado." }, 403);
    }
    return next();
  });
  for (const path of ["/api/medcalc/*", "/openapi", "/openapi/", "/mcp", "/mcp/"]) {
    app.use(path, async (c, next) => {
      if (isLoopbackClient(c)) return next();
      const requestOrigin = c.req.header("origin");
      if (requestOrigin !== undefined && !origins.has(requestOrigin)) {
        c.header("Vary", "Origin");
        return c.json({ ok: false, error: "Origem não autorizada." }, 403);
      }
      if (c.req.method !== "OPTIONS" && requireRemoteSession) {
        await requireRemoteSession(c);
      }
      return next();
    });
  }
  app.route(
    "/",
    createMedCalcRoutes(() => input.runtime.runPromise(MedCalcService), undefined, origins),
  );
  app.use("*", async (c, next) => {
    if (
      ["POST", "PATCH", "DELETE", "PUT"].includes(c.req.method) &&
      !origins.has(c.req.header("origin") ?? "")
    ) {
      return c.json({ ok: false, error: "Origem não autorizada." }, 403);
    }
    return next();
  });
  app.use(
    "*",
    cors({
      origin: (origin) => (origins.has(origin) ? origin : null),
      credentials: true,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type"],
      exposeHeaders: ["Content-Disposition", "X-Content-SHA256"],
    }),
  );
  app.use("*", (c, next) =>
    bodyLimit({
      maxSize:
        c.req.method === "POST" &&
        (c.req.path === "/api/vault/restore/uploads" || c.req.path === "/api/vault/deltas/uploads")
          ? nativeRestoreUploadMaxBytes
          : c.req.method === "POST" && isOcrExtractionPath(c.req.path)
            ? Math.ceil(ocrMaxBytes / 3) * 4 + 2 * 1024 * 1024
            : c.req.method === "POST" &&
                (c.req.path === "/api/patient-documents" ||
                  c.req.path === "/api/imports/historical-pdfs/preview" ||
                  c.req.path === "/api/imports/historical-pdfs/commit" ||
                  c.req.path === "/api/vidaas/prepare" ||
                  c.req.path === "/api/vidaas/smoke-local" ||
                  /^\/api\/vidaas\/attempts\/[^/]+\/(?:finish-local|import-signed)$/u.test(
                    c.req.path,
                  ))
              ? 16 * 1024 * 1024
              : (c.req.method === "POST" || c.req.method === "PATCH") &&
                  (c.req.path.startsWith("/api/letterheads") ||
                    (c.req.method === "POST" &&
                      (c.req.path === "/api/imports/patients/preview" ||
                        c.req.path === "/api/imports/patients/apply")))
                ? 4 * 1024 * 1024
                : c.req.method === "POST" && c.req.path === "/api/library/knowledge"
                  ? 2 * 1024 * 1024
                  : c.req.method === "POST" &&
                      (/^\/api\/encounters\/[^/]+\/device-delegation\/[^/]+$/u.test(c.req.path) ||
                        c.req.path === "/api/assistant/improve-document" ||
                        /^\/api\/assistant\/threads\/[^/]+\/messages$/u.test(c.req.path))
                    ? 1_572_864
                    : 65536,
      onError: (context) => context.json({ ok: false, error: "Solicitação muito grande." }, 413),
    })(c, next),
  );

  // External import only handles a reviewed PDF, never a native private key or PIN.
  // Permit authenticated HTTPS hub clients without extending native signing privileges.
  const isExternalSigningClient = (c: Context) =>
    isLoopbackClient(c) ||
    (secureCookie(c) &&
      (c.req.header("origin") === "https://" + c.req.header("host") ||
        (c.req.method === "GET" && !c.req.header("origin"))));
  return {
    secureCookie,
    origins,
    isLoopbackClient,
    isDirectLocalSigningClient: isLoopbackClient,
    isExternalSigningClient,
    resolveClientIp,
  };
}
