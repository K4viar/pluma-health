import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { isIP } from "node:net";
import { defaultRelayLimits, makeRelayQuota, type RelayLimits } from "./telemetry-quota";
import { makeRelayHandler, maxBody } from "./telemetry-relay-core";
export function makeTelemetryRelay(options: {
  origin: string;
  token: string;
  limits?: Partial<RelayLimits>;
  quotaDb?: Database;
  quotaKey?: string;
  now?: () => number;
  send?: typeof fetch;
}) {
  const limits = { ...defaultRelayLimits, ...options.limits };
  if (!Object.values(limits).every((x) => Number.isSafeInteger(x) && x > 0))
    throw new Error("Invalid quota");
  const quota = makeRelayQuota(
    options.quotaDb ?? new Database(":memory:"),
    options.quotaKey ?? options.token,
    limits,
  );
  return makeRelayHandler({ ...options, quota });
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
