import { Effect, Schema } from "effect";
import type { Context, Hono } from "hono";
import { getBunServer } from "@hono/bun";
import {
  VaultCreateInputSchema,
  VaultLifecycleError,
  VaultRecoveryChangeInputSchema,
  VaultRegenerateRecoveryInputSchema,
  VaultRotateMasterInputSchema,
  VaultSecuritySettingsInputSchema,
  VaultSetOsUnlockInputSchema,
  VaultUnlockMasterInputSchema,
  VaultUnlockRecoveryInputSchema,
} from "@pluma/contracts/vault";
import { ClinicalAssistantService } from "@pluma/server-runtime/clinical-assistant";
import { EncounterAiService } from "@pluma/server-runtime/encounter-ai";
import { EncounterAudioService } from "@pluma/server-runtime/encounter-audio";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { EncounterFocusService } from "@pluma/server-runtime/encounter-focus";
import { GpuScheduler } from "@pluma/server-runtime/gpu-scheduler";
import {
  buildSessionCookie,
  createInitialLocalAdmin,
  createSessionForUser,
} from "@pluma/server-runtime/native-auth";
import { NativeBackupService } from "@pluma/server-runtime/native-backup";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import { WebSocketTickets, type NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { WebSocketConnectionsService } from "@pluma/server-runtime/websocket-connections";
import { AppError } from "@pluma/shared/errors";
import type { registerNativeRequestSecurity } from "./native-request-security";
import {
  authorize,
  decodeNativeRequest,
  requestSessionMetadata,
  type NativeRouteAccess,
} from "./native-route-access";

function allowVaultVerification(c: Context) {
  if (c.env) getBunServer<Bun.Server<unknown>>(c)?.timeout?.(c.req.raw, 0);
}

export function registerNativeVaultRoutes(
  app: Hono,
  runtime: NativeRuntime,
  access: NativeRouteAccess,
  security: ReturnType<typeof registerNativeRequestSecurity>,
  managed = false,
  clearSigning: () => void = () => {},
) {
  const { execute, actor } = access;
  const { secureCookie, isLoopbackClient, resolveClientIp } = security;

  app.get("/api/desktop/shutdown-impact", async (c) => {
    if (!isLoopbackClient(c)) {
      return c.json(
        { ok: false, error: "Acesso disponível somente no computador principal." },
        403,
      );
    }
    const summary = await runtime.runPromise(
      Effect.gen(function* () {
        const connections = yield* (yield* WebSocketConnectionsService).activeSummary();
        const activeRecordings = yield* (yield* EncounterAudioService).activeCount;
        const status = yield* (yield* VaultLifecycleService).status;
        const queuedJobs = yield* (yield* NativeJobsService).activeCount;
        const activeJobs = status.state === "restoring" ? Math.max(1, queuedJobs) : queuedJobs;
        return {
          totalConnections: connections.totalConnections,
          remoteConnections: connections.remoteConnections,
          distinctSessions: connections.distinctSessions,
          distinctUsers: connections.distinctUsers,
          encounterConnections: connections.encounterConnections,
          activeRecordings,
          activeJobs,
        };
      }),
    );
    c.header("Cache-Control", "no-store");
    return c.json(summary);
  });

  app.get("/api/vault/status", async (c) => {
    const status = await execute(
      Effect.gen(function* () {
        return yield* (yield* VaultLifecycleService).status;
      }),
    );
    const isLoopback = isLoopbackClient(c);
    if (status.state !== "restoring" && !isLoopback) {
      return c.json({
        ...status,
        ...(managed && { managed: true }),
        ...(status.state !== "unlocked"
          ? {
              methods: {
                ...status.methods,
                osKeyring: false,
                osKeyringAvailable: false,
                osKeyringUnavailableReason: null,
              },
            }
          : {}),
        ...(!status.exposeProfilesOnLan ? { publicProfiles: [] } : {}),
      });
    }
    return c.json({ ...status, ...(managed && { managed: true }) });
  });

  app.post("/api/vault/create", async (c) => {
    const body = decodeNativeRequest(VaultCreateInputSchema, await c.req.json());
    const masterPassword = body.masterPassword ?? body.passphrase;
    if (!masterPassword) throw new AppError("Informe a senha mestra do cofre.", 400);
    allowVaultVerification(c);
    const profile = body.profile;
    if (profile?.password === masterPassword)
      throw new AppError("A senha do perfil deve ser diferente da senha mestra do cofre.", 400);
    const created = await execute(
      Effect.gen(function* () {
        return yield* (yield* VaultLifecycleService).create(
          {
            masterPassword,
            ...(body.enableOsUnlock !== undefined ? { enableOsUnlock: body.enableOsUnlock } : {}),
            ...(body.inactivityTimeoutMinutes !== undefined
              ? { inactivityTimeoutMinutes: body.inactivityTimeoutMinutes }
              : {}),
            ...(body.exposeProfilesOnLan !== undefined
              ? { exposeProfilesOnLan: body.exposeProfilesOnLan }
              : {}),
          },
          profile
            ? async (vault) => {
                const admin = await createInitialLocalAdmin(vault, {
                  name: profile.name,
                  email: profile.email,
                  crm: profile.crm,
                  specialty: profile.specialty,
                  password: profile.password,
                  pin: profile.pin,
                });
                return createSessionForUser(
                  vault,
                  admin.id,
                  requestSessionMetadata(c, resolveClientIp),
                );
              }
            : undefined,
        );
      }),
    );

    if (created.prepared) {
      const { user, token } = created.prepared;
      c.header("Set-Cookie", buildSessionCookie(token, { secure: secureCookie(c) }));
      return c.json({ status: created.status, recoveryKey: created.recoveryKey, user }, 201);
    }

    return c.json({ status: created.status, recoveryKey: created.recoveryKey }, 201);
  });

  app.post("/api/vault/unlock", async (c) => {
    const body = decodeNativeRequest(VaultUnlockMasterInputSchema, await c.req.json());
    const secret = body.password ?? body.passphrase;
    if (!secret) throw new AppError("Informe a senha mestra do cofre.", 400);
    allowVaultVerification(c);
    try {
      return c.json(
        await execute(
          Effect.gen(function* () {
            return yield* (yield* VaultLifecycleService).unlock(secret);
          }),
        ),
      );
    } catch (error) {
      if (error instanceof VaultLifecycleError && error.code === "unavailable") {
        throw new AppError("Não foi possível abrir o cofre.", 400);
      }
      throw error;
    }
  });

  app.post("/api/vault/unlock/os", async (c) => {
    await c.req.arrayBuffer();
    if (!isLoopbackClient(c)) {
      return c.json(
        {
          ok: false,
          error: "Desbloqueio pelo cofre do sistema disponível somente no computador principal.",
        },
        403,
      );
    }
    allowVaultVerification(c);
    return c.json(
      await execute(
        Effect.gen(function* () {
          return yield* (yield* VaultLifecycleService).unlockWithOsKeyring;
        }),
      ),
    );
  });

  app.post("/api/vault/unlock/recovery", async (c) => {
    const body = decodeNativeRequest(VaultUnlockRecoveryInputSchema, await c.req.json());
    allowVaultVerification(c);
    return c.json(
      await execute(
        Effect.gen(function* () {
          return yield* (yield* VaultLifecycleService).unlockWithRecoveryKey(
            body.recoveryKey,
            body.newMasterPassword,
          );
        }),
      ),
    );
  });

  app.post("/api/vault/lock", async (c) => {
    decodeNativeRequest(Schema.Record(Schema.String, Schema.Never), await c.req.json());
    await execute(
      Effect.gen(function* () {
        const lifecycle = yield* VaultLifecycleService;
        yield* lifecycle.withVault((vault) =>
          Effect.try({
            try: () => {
              authorize(vault, c.req.raw.headers, "settings:manage");
              allowVaultVerification(c);
            },
            catch: (error) => error,
          }),
        );
        yield* (yield* NativeBackupService).beforeLock.pipe(
          Effect.timeout("30 seconds"),
          Effect.catchCause(() =>
            Effect.logWarning(
              "Cópia antes do bloqueio não concluída; o bloqueio do cofre será preservado.",
            ),
          ),
        );
        yield* lifecycle.lock((vault) =>
          Effect.try({
            try: () => {
              authorize(vault, c.req.raw.headers, "settings:manage");
              allowVaultVerification(c);
            },
            catch: (error) => error,
          }),
        );
      }),
    );
    clearSigning();
    await runtime.runPromise(
      Effect.gen(function* () {
        yield* (yield* WebSocketConnectionsService).closeAll(1008, "Cofre bloqueado");
        yield* (yield* WebSocketTickets).clear;
        yield* (yield* NativeBackupService).clearTransient;
        yield* (yield* EncounterAudioService).clear;
        yield* (yield* EncounterAiService).clear;
        yield* (yield* ClinicalAssistantService).clear;
        yield* (yield* EncounterCollaboration).clear;
        yield* (yield* EncounterFocusService).clear;
        yield* (yield* GpuScheduler).evictAllIdle();
      }),
    );
    return c.json({ ok: true });
  });

  app.post("/api/vault/recovery", async (c) => {
    const raw: unknown = await c.req.json();
    const current = await actor(c, "settings:manage");
    allowVaultVerification(c);
    let currentPassword: string;
    let newPassword: string;
    if (raw && typeof raw === "object" && "currentPassword" in raw) {
      const body = decodeNativeRequest(VaultRotateMasterInputSchema, raw);
      currentPassword = body.currentPassword;
      newPassword = body.newPassword;
    } else {
      const body = decodeNativeRequest(VaultRecoveryChangeInputSchema, raw);
      currentPassword = body.currentPassphrase;
      newPassword = body.newPassphrase;
    }
    const status = await execute(
      Effect.gen(function* () {
        return yield* (yield* VaultLifecycleService).rotateMasterPassword(
          current,
          currentPassword,
          newPassword,
        );
      }),
    );
    return c.json({ ok: true, status });
  });

  app.post("/api/vault/recovery-key/regenerate", async (c) => {
    const body = decodeNativeRequest(VaultRegenerateRecoveryInputSchema, await c.req.json());
    const current = await actor(c, "settings:manage");
    allowVaultVerification(c);
    const result = await execute(
      Effect.gen(function* () {
        return yield* (yield* VaultLifecycleService).regenerateRecoveryKey(
          current,
          body.currentPassword,
        );
      }),
    );
    return c.json(result);
  });

  app.post("/api/vault/os-unlock", async (c) => {
    const body = decodeNativeRequest(VaultSetOsUnlockInputSchema, await c.req.json());
    const current = await actor(c, "settings:manage");
    const status = await execute(
      Effect.gen(function* () {
        return yield* (yield* VaultLifecycleService).setOsUnlock(
          current,
          body.currentPassword,
          body.enabled,
        );
      }),
    );
    return c.json({ ok: true, status });
  });

  app.patch("/api/vault/security", async (c) => {
    const body = decodeNativeRequest(VaultSecuritySettingsInputSchema, await c.req.json());
    const current = await actor(c, "settings:manage");
    const status = await execute(
      Effect.gen(function* () {
        return yield* (yield* VaultLifecycleService).setSecuritySettings(current, body);
      }),
    );
    return c.json({ ok: true, status });
  });
}
