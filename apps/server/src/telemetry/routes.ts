import {
  telemetryPreferencesSchema,
  telemetryStatusSchema,
  type TelemetryFeature,
} from "@medsuite/contracts/settings";
import { Effect, Schema } from "effect";
import type { Hono } from "hono";
import type { NativeRouteAccess } from "../native-route-access";
import { decodeNativeRequest } from "../native-route-access";
import type { Analytics } from "./analytics";

// Match fixed operation types, never transmit the request path or response.
const operations: readonly [RegExp, TelemetryFeature][] = [
  [/^\/api\/vault\/create$/, "vault_setup"],
  [/^\/api\/pairing-tokens\/consume$/, "pairing"],
  [/^\/api\/assistant\/threads\/[^/]+\/messages$/, "assistant"],
  [/^\/api\/encounters\/[^/]+\/scribe\/propose$/, "scribe"],
  [/^\/api\/encounters\/[^/]+\/scores\/propose$/, "scores"],
  [/^\/api\/encounters\/[^/]+\/rx\/propose$/, "prescriptions"],
  [/^\/api\/ocr\/extract$/, "ocr"],
  [/^\/api\/vault\/snapshots$/, "backup"],
  [/^\/api\/vault\/restore\/apply$/, "restore"],
  [/^\/api\/settings\/local-resources$/, "model_setup"],
];
export function registerTelemetryRoutes(
  app: Hono,
  analytics: Analytics,
  actor: NativeRouteAccess["actor"],
) {
  app.use("/api/*", async (c, next) => {
    const feature =
      c.req.method === "POST"
        ? operations.find(([pattern]) => pattern.test(c.req.path))?.[1]
        : undefined;
    if (!feature) {
      await next();
      return;
    }
    const start = performance.now();
    await next();
    // Ignore authorization/validation failures; the duration is HTTP operation time, not model inference time.
    if (c.res.status < 400 || c.res.status >= 500)
      Effect.runSync(
        analytics.record({
          event: "operation",
          feature,
          success: c.res.status < 400,
          durationMs: performance.now() - start,
        }),
      );
  });
  const status = () => Schema.encodeSync(telemetryStatusSchema)(analytics.status());
  app.get("/api/settings/telemetry", async (c) => {
    await actor(c, "settings:manage");
    return c.json(status());
  });
  app.patch("/api/settings/telemetry", async (c) => {
    await actor(c, "settings:manage");
    analytics.update(decodeNativeRequest(telemetryPreferencesSchema, await c.req.json()));
    return c.json(status());
  });
}
