import { requireStagingAccess, stagingAccessConfig } from "./hosted-staging-access";
import {
  googleLoginConfig,
  registerNativeGoogleAuth,
  type GoogleLoginConfig,
  type GoogleLoginDependencies,
} from "./native-google-auth";
import type { DeploymentMode } from "@pluma/contracts/environment";
import { registerTelemetryRoutes } from "./telemetry/routes";
import type { Analytics } from "./telemetry/analytics";
import { UuidString } from "@pluma/contracts/schema";
import { Cause, Effect, Exit, Schema } from "effect";
import { Hono } from "hono";
import type { Context } from "hono";
import {
  webSocketTicketPath,
  webSocketTicketSchema,
  webSocketTicketTargetSchema,
} from "@pluma/contracts/ws";
import type { Permission } from "@pluma/contracts/permissions";
import { hasVaultSession, readVaultSession } from "@pluma/server-runtime/native-auth";
import {
  AuditScanLimitsOverride,
  ClinicalRequestSession,
  NativeClinicalService,
  type NativeClinicalRepository,
} from "@pluma/server-runtime/native-clinical";
import type { AuditScanLimits } from "@pluma/server-runtime/native-clinical";
import { WebSocketTickets, type NativeRuntime } from "@pluma/server-runtime/native-runtime";
import type { ManagedResources } from "@pluma/server-runtime/local-resources";
import { registerNativeAssistantRoutes } from "./native-assistant-routes";
import { registerNativeBackupRoutes } from "./native-backup-routes";
import { registerNativeClinicalRoutes } from "./native-clinical-routes";
import { registerNativeEncounterDocRoutes } from "./native-encounter-docs-routes";
import { registerNativeEncounterRoutes } from "./native-encounter-routes";
import { registerNativeExportImportRoutes } from "./native-export-import-routes";
import { registerNativeEncounterWebSocket } from "./native-encounter-websocket";
import { registerNativeExternalRxRoutes } from "./native-external-rx-routes";
import { registerNativeGoogleCalendarRoutes } from "./native-google-calendar-routes";
import { registerNativeLibraryRoutes } from "./native-library-routes";
import { registerNativePairingRoutes } from "./native-pairing-routes";
import { registerNativeScheduleRoutes } from "./native-schedule-routes";
import { registerNativeUserRoutes } from "./native-user-routes";
import { registerNativeWebSocket } from "./native-websocket";
import { registerNativeWorkspaceOpsRoutes } from "./native-workspace-ops-routes";
import { registerNativeAuthRoutes } from "./native-auth-routes";
import { registerNativeEnvironmentRoutes } from "./native-environment-routes";
import { nativeHttpError } from "./native-http-errors";
import { registerNativeOcrRoutes } from "./native-ocr-routes";
import { registerNativePatientRoutes } from "./native-patient-routes";
import { registerNativeRequestSecurity } from "./native-request-security";
import { authorize, createNativeRouteAccess, decodeNativeRequest } from "./native-route-access";
import { registerNativeVaultRoutes } from "./native-vault-routes";
import { registerLocalResourceRoutes } from "./local-resource-routes";
import type { VidaasConfiguration } from "./native-vidaas-config";
import { registerNativeVidaasRoutes, type LocalSigningAdapter } from "./native-vidaas-routes";
import { discoverServerEndpoints } from "./network-endpoints";

export interface CreateNativeAppInput {
  readonly runtime: NativeRuntime;
  readonly deploymentMode?: DeploymentMode;
  readonly managedUnlock?: boolean;
  readonly analytics?: Analytics;
  readonly vidaasConfiguration?: (
    provider?: "vidaas" | "birdid" | "safeid",
  ) => VidaasConfiguration | null;
  readonly localSigningAdapter?: LocalSigningAdapter;
  readonly baseUrl: string;
  readonly webOrigin: string;
  readonly extraOrigins?: readonly string[];
  readonly desktopShell?: boolean;
  readonly managedResources?: ManagedResources;
  readonly resolveClientIp?: (c: Context) => string | null;
  readonly googleLogin?: {
    readonly config: GoogleLoginConfig;
    readonly dependencies?: GoogleLoginDependencies;
  };
  readonly auditLimits?: AuditScanLimits;
}

export function createNativeApp(input: CreateNativeAppInput) {
  const app = new Hono();
  if (input.deploymentMode === "hosted-staging" && new URL(input.baseUrl).protocol === "https:")
    app.use("*", requireStagingAccess(stagingAccessConfig(process.env)));
  const access = createNativeRouteAccess(input.runtime);
  const { execute, withVault, syncProfiles, actor, authorizedSession } = access;
  const security = registerNativeRequestSecurity(app, input, access.requireAuthenticatedSession);
  const { origins } = security;
  if (input.deploymentMode === "hosted-staging" && new URL(input.baseUrl).protocol === "https:") {
    app.use("/api/*", async (c, next) => {
      if (
        c.req.method === "POST" &&
        [
          "/api/vault/create",
          "/api/setup/admin",
          "/api/vault/unlock/os",
          "/api/vault/os-unlock",
        ].includes(c.req.path)
      )
        return c.json(
          { ok: false, error: "Operação reservada à preparação local do ambiente." },
          403,
        );
      await next();
      return undefined;
    });
  }
  if (input.managedUnlock) {
    app.use("/api/*", async (c, next) => {
      if (
        ["POST", "PATCH"].includes(c.req.method) &&
        [
          "/api/vault/create",
          "/api/setup/admin",
          "/api/vault/lock",
          "/api/vault/unlock",
          "/api/vault/unlock/os",
          "/api/vault/unlock/recovery",
          "/api/vault/recovery",
          "/api/vault/recovery-key/regenerate",
          "/api/vault/os-unlock",
          "/api/vault/security",
          "/api/vault/restore/apply",
          "/api/vault/restore/uploads",
          "/api/vault/restore/preflight",
          "/api/vault/backup-policy",
          "/api/vault/deltas/uploads",
          "/api/vault/deltas/preflight",
          "/api/vault/deltas/apply",
        ].includes(c.req.path)
      )
        return c.json(
          { ok: false, error: "Operação de custódia reservada ao operador do ambiente." },
          403,
        );
      await next();
      return undefined;
    });
  }
  if (input.analytics) registerTelemetryRoutes(app, input.analytics, actor);
  registerLocalResourceRoutes(app, input, actor, security.isLoopbackClient);

  const googleLogin = input.googleLogin?.config ?? googleLoginConfig(process.env, input.baseUrl);
  if (googleLogin)
    registerNativeGoogleAuth(
      app,
      googleLogin,
      input.baseUrl,
      access,
      security.resolveClientIp,
      input.googleLogin?.dependencies,
    );
  registerNativeEnvironmentRoutes(app, input, actor, Boolean(googleLogin));
  const clearSigning = (sessionIds?: readonly string[]) => clearSigningRoutes(sessionIds);
  registerNativeVaultRoutes(
    app,
    input.runtime,
    access,
    security,
    input.managedUnlock,
    clearSigning,
  );
  registerNativeAuthRoutes(app, input.runtime, access, security, clearSigning);
  registerNativePatientRoutes(app, access);

  registerNativePairingRoutes(app, {
    runtime: input.runtime,
    actor: (c) => actor(c, "settings:manage"),
    connectRoutes: (c) =>
      discoverServerEndpoints({
        baseUrl: input.baseUrl,
        requestHost: c.req.header("host"),
        extraOrigins: input.extraOrigins,
      }).connectRoutes,
  });
  registerNativeBackupRoutes(app, {
    runtime: input.runtime,
    baseUrl: input.baseUrl,
    ...(input.managedUnlock && { managed: true }),
    actor: (c, permission = "settings:manage") => actor(c, permission),
    deltaAuthority: async (c) => {
      const session = await access.requireAuthenticatedSession(c);
      return { actor: session.user, sessionId: session.sessionId };
    },
  });

  const readSession = (headers: Headers) => withVault((vault) => readVaultSession(vault, headers));

  app.post(webSocketTicketPath, async (c) => {
    const target = decodeNativeRequest(webSocketTicketTargetSchema, await c.req.json());
    const result = await input.runtime.runPromiseExit(
      Effect.flatMap(WebSocketTickets, (tickets) => tickets.mint(c.req.raw.headers, target)),
      { signal: c.req.raw.signal },
    );
    if (Exit.isFailure(result)) throw Cause.squash(result.cause);
    return c.json(Schema.encodeSync(webSocketTicketSchema)(result.value), 201);
  });

  registerNativeEncounterRoutes(app, { runtime: input.runtime, actor, session: readSession });
  registerNativeEncounterWebSocket(app, {
    runtime: input.runtime,
    origins,
    isLoopback: security.isLoopbackClient,
    hasSession: (sessionId, userId) =>
      withVault((vault) => hasVaultSession(vault, sessionId, userId)),
  });
  registerNativeWebSocket(app, {
    runtime: input.runtime,
    origins,
    isLoopback: security.isLoopbackClient,
  });
  registerNativeUserRoutes(app, {
    runtime: input.runtime,
    syncProfiles,
    clearSigning: (ids) => clearSigningRoutes(ids),
    clearUserSigning: (id) => clearSigningRoutes(undefined, id),
    access: (c, work) =>
      withVault((vault) => work(vault, authorize(vault, c.req.raw.headers, "users:manage"))),
  });
  const runClinical = async <A>(
    c: Context,
    permission: Permission,
    work: (repository: NativeClinicalRepository) => A,
  ): Promise<A> => {
    const { actor: current, sessionId } = await authorizedSession(c, permission);
    const base = Effect.gen(function* () {
      return yield* (yield* NativeClinicalService).perform(
        current,
        work,
        permission === "records:read" || permission === "patients:read"
          ? {
              operation: c.req.routePath,
              subjectId: Schema.is(UuidString)(c.req.param("id")) ? c.req.param("id")! : null,
            }
          : undefined,
      );
    }).pipe(Effect.provideService(ClinicalRequestSession, sessionId));
    return execute(
      input.auditLimits
        ? base.pipe(Effect.provideService(AuditScanLimitsOverride, input.auditLimits))
        : base,
    );
  };
  registerNativeAssistantRoutes(app, { runtime: input.runtime, actor, session: readSession });
  registerNativeExternalRxRoutes(app, input.runtime, access);
  registerNativeExportImportRoutes(app, runClinical, actor);
  registerNativeClinicalRoutes(app, runClinical);
  const clearSigningRoutes = registerNativeVidaasRoutes(
    app,
    runClinical,
    input.vidaasConfiguration,
    security.isDirectLocalSigningClient,
    input.localSigningAdapter,
    security.isExternalSigningClient,
  );
  registerNativeOcrRoutes(app, input.runtime, access, runClinical);
  registerNativeEncounterDocRoutes(app, runClinical);
  registerNativeLibraryRoutes(app, runClinical);
  registerNativeScheduleRoutes(app, runClinical);
  registerNativeWorkspaceOpsRoutes(app, runClinical);
  registerNativeGoogleCalendarRoutes(app, input.runtime);

  app.onError(nativeHttpError);
  return app;
}
