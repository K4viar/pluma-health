import { randomUUID } from "node:crypto";
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { isIP } from "node:net";
import { defaultRelayLimits, makeRelayQuota, type RelayLimits } from "./telemetry-quota";
import { Schema } from "effect";
import { UuidString } from "@medsuite/contracts/schema";
import { AiRole } from "@medsuite/contracts/ai/provider-config";
import { telemetryFeatureSchema, telemetryProcessSchema } from "@medsuite/contracts/settings";

const numeric = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000_000_000 }));
const optionalNumeric = Schema.optionalKey(numeric);
const base = {
  app_version: Schema.String.check(
    Schema.isPattern(/^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-(?:alpha|beta|rc)(?:\.\d{1,5})?)?$/u),
  ),
  platform: Schema.Literals(["linux", "win32", "darwin"]),
  architecture: Schema.Literals(["x64", "arm64"]),
  $process_person_profile: Schema.Literal(false),
  $geoip_disable: Schema.Literal(true),
};
const envelope = {
  uuid: UuidString,
  distinct_id: UuidString,
  timestamp: Schema.String.check(Schema.isMaxLength(32)),
};
const event = <Name extends string, Fields extends Schema.Struct.Fields>(
  name: Name,
  fields: Fields,
) =>
  Schema.Struct({
    ...envelope,
    event: Schema.Literal(name),
    properties: Schema.Struct({ ...base, ...fields }),
  });
const usageFields = {
  duration_ms: optionalNumeric,
};
const normal = Schema.Union([
  event("app_started", usageFields),
  event("telemetry_probe", {}),
  event("startup_performance", { duration_ms: numeric }),
  event("app_start_failed", {}),
  event("unclean_shutdown", {}),
  event("feature_used", { ...usageFields, feature: telemetryFeatureSchema }),
  event("operation_performance", { feature: telemetryFeatureSchema, duration_ms: numeric }),
  event("operation_failed", { feature: telemetryFeatureSchema, duration_ms: optionalNumeric }),
  event("resource_sample", {
    rss_mib: numeric,
    heap_mib: numeric,
    cpu_percent: numeric,
    host_memory_mib: numeric,
  }),
  event("sidecar_resource_sample", {
    component: telemetryProcessSchema,
    rss_mib: numeric,
    cpu_percent: numeric,
    process_count: numeric,
    gpu_memory_mib: optionalNumeric,
  }),
  event("gpu_resource_sample", {
    total_mib: numeric,
    free_mib: numeric,
    swaps: numeric,
    evictions: numeric,
  }),
]);
const ai = event("$ai_generation", {
  $ai_trace_id: UuidString,
  $ai_span_id: UuidString,
  $ai_session_id: Schema.Null,
  $ai_span_name: Schema.Literal("pluma.inference"),
  $ai_latency: numeric,
  duration_ms: numeric,
  role: AiRole,
  backend: Schema.Literals(["local", "cloud", "injected"]),
  $ai_is_error: Schema.optionalKey(Schema.Boolean),
  $ai_input_tokens: optionalNumeric,
  $ai_output_tokens: optionalNumeric,
});
const decodeNormal = Schema.decodeUnknownSync(
  Schema.Struct({
    api_key: Schema.Literal("pluma-relay-v1"),
    batch: Schema.Array(normal).check(Schema.isMaxLength(20)),
  }),
  { onExcessProperty: "error" },
);
const decodeAi = Schema.decodeUnknownSync(
  Schema.Struct({
    created_at: Schema.String.check(Schema.isMaxLength(32)),
    batch: Schema.Array(
      Schema.Struct({
        ...ai.fields,
        options: Schema.Struct({ process_person_profile: Schema.Literal(false) }),
      }),
    ).check(Schema.isMaxLength(20)),
  }),
  { onExcessProperty: "error" },
);
const replySchema = Schema.Struct({
  results: Schema.Record(
    Schema.String,
    Schema.Struct({ result: Schema.Literals(["ok", "warning", "drop", "retry"]) }),
  ),
});
const maxBody = 64 * 1024;
const dayMs = 86400000;
const reject = (status: number) =>
  new Response(null, { status, headers: status === 429 ? { "Retry-After": "3600" } : {} });

export function makeTelemetryRelay(options: {
  origin: string;
  token: string;
  limits?: Partial<RelayLimits>;
  quotaDb?: Database;
  quotaKey?: string;
  now?: () => number;
  send?: typeof fetch;
}) {
  if (
    !["https://us.i.posthog.com", "https://eu.i.posthog.com"].includes(options.origin) ||
    !options.token
  )
    throw new Error("Configure an upstream PostHog ingestion origin and project token");
  const limits = { ...defaultRelayLimits, ...options.limits };
  if (!Object.values(limits).every((x) => Number.isSafeInteger(x) && x > 0))
    throw new Error("Invalid quota");
  const now = options.now ?? Date.now;
  const send = options.send ?? fetch;
  const quota = makeRelayQuota(
    options.quotaDb ?? new Database(":memory:"),
    options.quotaKey ?? options.token,
    limits,
  );
  let inFlight = 0;
  return async function handle(request: Request, address: string) {
    const path = new URL(request.url).pathname;
    const isAi = path === "/i/v1/ai/events";
    if (request.method === "GET" && path === "/healthz") return new Response(null, { status: 204 });
    if (request.method !== "POST" || (!isAi && path !== "/batch/")) return reject(404);
    if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
      return reject(415);
    if (Number(request.headers.get("content-length") ?? 0) > maxBody) return reject(413);
    if (inFlight >= 16) return reject(429);
    try {
      if (!quota.request(address, now())) return reject(429);
    } catch {
      return reject(503);
    }
    inFlight++;
    try {
      let raw: unknown;
      try {
        const reader = request.body?.getReader();
        if (!reader) return reject(400);
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let size = 0;
        while (true) {
          // eslint-disable-next-line no-await-in-loop -- Read each chunk before admitting another to enforce the body limit.
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > maxBody) {
            // eslint-disable-next-line no-await-in-loop -- Stop the bounded stream before returning a rejection.
            await reader.cancel();
            return reject(413);
          }
          chunks.push(new Uint8Array(next.value));
        }
        raw = JSON.parse(await new Blob(chunks).text());
      } catch {
        return reject(400);
      }
      let batch;
      try {
        batch = isAi ? decodeAi(raw).batch : decodeNormal(raw).batch;
      } catch {
        return reject(400);
      }
      if (batch.length === 0 || batch.length > 20) return reject(400);
      const install = batch[0]?.distinct_id;
      if (
        !install ||
        batch.some(
          (x) =>
            x.distinct_id !== install ||
            !Number.isFinite(Date.parse(x.timestamp)) ||
            Math.abs(now() - Date.parse(x.timestamp)) > dayMs * 3,
        )
      )
        return reject(400);
      if (new Set(batch.map((x) => x.uuid)).size !== batch.length) return reject(400);
      // Reserve before network delivery; ambiguous failures never refund budget.
      try {
        if (!quota.events(install, isAi, batch.length, now())) return reject(429);
      } catch {
        return reject(503);
      }
      const timestamp = new Date(now()).toISOString();
      const result = await send(options.origin + path, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: isAi
          ? {
              "Content-Type": "application/json",
              Authorization: "Bearer " + options.token,
              "User-Agent": "pluma-health-relay/1",
              "PostHog-Sdk-Info": "pluma-health-relay/1",
              "PostHog-Request-Id": randomUUID(),
              "PostHog-Attempt": "1",
              "PostHog-Request-Timestamp": timestamp,
            }
          : { "Content-Type": "application/json" },
        body: JSON.stringify(
          isAi ? { created_at: timestamp, batch } : { api_key: options.token, batch },
        ),
      });
      if (!result.ok) {
        await result.body?.cancel();
        return reject(result.status === 429 ? 429 : result.status >= 500 ? 502 : result.status);
      }
      if (!isAi) {
        await result.body?.cancel();
        return new Response(null, { status: 200 });
      }
      const { results } = Schema.decodeUnknownSync(replySchema)(await result.json());
      return Response.json({
        results: Object.fromEntries(
          batch.map((item) => [item.uuid, results[item.uuid] ?? { result: "retry" }]),
        ),
      });
    } catch {
      return reject(502);
    } finally {
      inFlight--;
    }
  };
}

if (import.meta.main) {
  const path = process.env.PLUMA_RELAY_QUOTA_DB;
  if (!path || path === ":memory:")
    throw new Error("Set PLUMA_RELAY_QUOTA_DB to a persistent local database path");
  process.umask?.(0o077);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const quotaDb = new Database(path, { create: true });
  const handler = makeTelemetryRelay({
    quotaDb,
    origin: process.env.PLUMA_RELAY_UPSTREAM_ORIGIN ?? "",
    token: process.env.PLUMA_RELAY_UPSTREAM_TOKEN ?? "",
    limits: {
      dailyGlobal: Number(process.env.PLUMA_RELAY_DAILY_EVENTS ?? defaultRelayLimits.dailyGlobal),
      dailyInstallation: Number(
        process.env.PLUMA_RELAY_DAILY_INSTALLATION_EVENTS ?? defaultRelayLimits.dailyInstallation,
      ),
      monthlyProduct: Number(
        process.env.PLUMA_RELAY_MONTHLY_PRODUCT_EVENTS ?? defaultRelayLimits.monthlyProduct,
      ),
      monthlyAi: Number(process.env.PLUMA_RELAY_MONTHLY_AI_EVENTS ?? defaultRelayLimits.monthlyAi),
      dailyRequests: Number(
        process.env.PLUMA_RELAY_DAILY_REQUESTS ?? defaultRelayLimits.dailyRequests,
      ),
      requestsPerAddress: Number(
        process.env.PLUMA_RELAY_DAILY_ADDRESS_REQUESTS ?? defaultRelayLimits.requestsPerAddress,
      ),
    },
  });
  Bun.serve({
    hostname: "127.0.0.1",
    port: Number(process.env.PLUMA_RELAY_PORT ?? 8789),
    maxRequestBodySize: maxBody,
    idleTimeout: 10,
    fetch: (request, server) => {
      const peer = server.requestIP(request)?.address ?? "unknown";
      const forwarded = request.headers.get("X-Pluma-Client-IP") ?? "";
      const trustProxy =
        process.env.PLUMA_RELAY_TRUST_LOOPBACK_PROXY === "true" &&
        ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer);
      return handler(request, trustProxy && isIP(forwarded) ? forwarded : peer);
    },
  });
  console.log("Pluma telemetry relay listening on loopback.");
}
