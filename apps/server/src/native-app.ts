import { UuidString } from "@medsuite/contracts/schema";
import { Cause, Effect, Exit, Schema } from "effect";
import { Hono } from "hono";
import type { Context } from "hono";
import {
  webSocketTicketPath,
  webSocketTicketSchema,
  webSocketTicketTargetSchema,
} from "@medsuite/contracts/ws";
import type { Permission } from "@medsuite/contracts/permissions";
import { hasVaultSession, readVaultSession } from "@medsuite/server-runtime/native-auth";
import { NativeClinicalService } from "@medsuite/server-runtime/native-clinical";
import type { NativeClinicalRepository } from "@medsuite/server-runtime/native-clinical";
import { WebSocketTickets, type NativeRuntime } from "@medsuite/server-runtime/native-runtime";
import type { ManagedResources } from "@medsuite/server-runtime/local-resources";
import { registerNativeAssistantRoutes } from "./native-assistant-routes";
import { registerNativeBackupRoutes } from "./native-backup-routes";
import { registerNativeClinicalRoutes } from "./native-clinical-routes";
import { registerNativeEncounterDocRoutes } from "./native-encounter-docs-routes";
import { registerNativeEncounterRoutes } from "./native-encounter-routes";
import { registerNativeEncounterWebSocket } from "./native-encounter-websocket";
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
  readonly vidaasConfiguration?: () => VidaasConfiguration | null;
  readonly localSigningAdapter?: LocalSigningAdapter;
  readonly baseUrl: string;
  readonly webOrigin: string;
  readonly extraOrigins?: readonly string[];
  readonly desktopShell?: boolean;
  readonly managedResources?: ManagedResources;
  readonly resolveClientIp?: (c: Context) => string | null;
}

export function createNativeApp(input: CreateNativeAppInput) {
  const app = new Hono();
  const access = createNativeRouteAccess(input.runtime);
  const { execute, withVault, syncProfiles, actor } = access;
  const security = registerNativeRequestSecurity(app, input);
  const { origins } = security;
  registerLocalResourceRoutes(app, input, actor, security.isLoopbackClient);

  registerNativeEnvironmentRoutes(app, input, actor);
  registerNativeVaultRoutes(app, input.runtime, access, security);
  registerNativeAuthRoutes(app, input.runtime, access, security);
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
    hasSession: (sessionId, userId) =>
      withVault((vault) => hasVaultSession(vault, sessionId, userId)),
  });
  registerNativeWebSocket(app, {
    runtime: input.runtime,
    origins,
  });
  registerNativeUserRoutes(app, {
    runtime: input.runtime,
    syncProfiles,
    access: (c, work) =>
      withVault((vault) => work(vault, authorize(vault, c.req.raw.headers, "users:manage"))),
  });
  const runClinical = async <A>(
    c: Context,
    permission: Permission,
    work: (repository: NativeClinicalRepository) => A,
  ) => {
    const current = await actor(c, permission);
    return execute(
      Effect.gen(function* () {
        return yield* (yield* NativeClinicalService).perform(
          current,
          work,
          permission === "records:read"
            ? {
                operation: c.req.routePath,
                subjectId: Schema.is(UuidString)(c.req.param("id")) ? c.req.param("id")! : null,
              }
            : undefined,
        );
      }),
    );
  };
  registerNativeAssistantRoutes(app, { runtime: input.runtime, actor });
  registerNativeClinicalRoutes(app, runClinical);
  registerNativeVidaasRoutes(
    app,
    runClinical,
    input.vidaasConfiguration,
    security.isLoopbackClient,
    input.localSigningAdapter,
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
