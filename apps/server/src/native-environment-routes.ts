import { version as appVersion } from "../package.json";
import { Effect, Schema } from "effect";
import type { Hono } from "hono";
import { plumaEnvironmentResponseSchema } from "@medsuite/contracts/environment";
import { ServerEnvironmentIdentity } from "@medsuite/server-runtime/native-runtime";
import { VaultLifecycleService } from "@medsuite/server-runtime/vault";
import type { CreateNativeAppInput } from "./native-app";
import type { NativeRouteAccess } from "./native-route-access";
import { discoverServerEndpoints } from "./network-endpoints";

export function registerNativeEnvironmentRoutes(
  app: Hono,
  input: CreateNativeAppInput,
  actor: NativeRouteAccess["actor"],
  googleSignIn = false,
) {
  app.get("/api/environment", async (c) => {
    const { environmentId, state } = await input.runtime.runPromise(
      Effect.gen(function* () {
        const { environmentId: environmentIdLocal } = yield* ServerEnvironmentIdentity;
        const stateLocal = yield* (yield* VaultLifecycleService).status;
        return { environmentId: environmentIdLocal, state: stateLocal };
      }),
    );
    const discovered = discoverServerEndpoints({
      baseUrl: input.baseUrl,
      requestHost: c.req.header("host"),
      extraOrigins: input.extraOrigins,
    });
    return c.json(
      Schema.decodeUnknownSync(plumaEnvironmentResponseSchema)({
        environment: {
          deploymentMode: input.deploymentMode ?? "local",
          environmentId,
          label: "Pluma Health",
          serverVersion: appVersion,
          databaseLabel: "clinic.pepvault",
          platform: {
            os: ["win32", "linux", "darwin"].includes(process.platform)
              ? process.platform === "win32"
                ? "windows"
                : process.platform
              : "unknown",
            arch: ["x64", "arm64"].includes(process.arch) ? process.arch : "other",
          },
          capabilities: {
            encryptedDatabase: true,
            localOnly: discovered.capabilities.localOnly,
            lanAccess: discovered.capabilities.lanAccess,
            tailscaleAccess: discovered.capabilities.tailscaleAccess,
            backup: true,
            restore: true,
            localAi: true,
            desktopShell: Boolean(input.desktopShell),
            googleSignIn,
          },
        },
        endpoints: discovered.endpoints,

        status:
          state.state === "unlocked"
            ? "ready"
            : state.state === "restoring"
              ? "degraded"
              : "locked",
      }),
    );
  });

  app.get("/api/settings/status", async (c) => {
    await actor(c, "settings:read");
    const url = new URL(input.baseUrl);
    return c.json({
      database: {
        encrypted: true,
        path: "clinic.pepvault",
        driver: "bun:sqlite/application-aead",
        sqliteHeaderIsPlaintext: true,
      },
      network: {
        host: url.hostname,
        port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
        mode: ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
          ? "localhost"
          : url.hostname.endsWith(".ts.net")
            ? "tailscale"
            : "lan",
        origin: url.origin,
      },
      websocketPath: "/ws",
    });
  });

  app.get("/healthz", (c) => c.json({ ok: true, storage: "native-vault" }));
}
