import { createHash } from "node:crypto";
import { Effect } from "effect";
import type { Context, Hono } from "hono";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import {
  changePasswordInputSchema,
  removeUserPinInputSchema,
  setUserPinInputSchema,
  signInWithPasswordInputSchema,
  signInWithPinInputSchema,
  updateMyProfileInputSchema,
} from "@pluma/contracts/auth";
import { NativeInitialAdminInputSchema } from "@pluma/contracts/native-auth";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { nativeSystemAuditReducer } from "@pluma/projections/system-audit";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  changeOwnPassword,
  completePasswordSignIn,
  completePinSignIn,
  createInitialLocalAdmin,
  listAuthProfiles,
  needsInitialSetup,
  preparePasswordSignIn,
  preparePinSignIn,
  readVaultSession,
  removeOwnPin,
  setOwnPin,
  signOutSession,
  updateOwnLocalProfile,
  USER_PIN_MAX_ATTEMPTS,
  verifyPreparedPassword,
  verifyPreparedPin,
} from "@pluma/server-runtime/native-auth";
import { WebSocketTickets, type NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { WebSocketConnectionsService } from "@pluma/server-runtime/websocket-connections";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { registerNativeRequestSecurity } from "./native-request-security";
import {
  decodeNativeRequest,
  requestSessionMetadata,
  type NativeRouteAccess,
} from "./native-route-access";

/**
 * Global cap on concurrent Argon2 derivations. Each derivation allocates
 * 64 MiB, and login identifiers are attacker-controlled strings, so the
 * per-identity reservation alone would allow ~1,024 simultaneous
 * derivations from the clinic LAN. At most 4 run at once (256 MiB) and at
 * most 16 more wait; beyond that the attempt is refused with 429 instead
 * of queueing unboundedly ahead of a legitimate sign-in.
 */
export class DerivationGate {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly maxConcurrent = 4,
    private readonly maxWaiting = 16,
  ) {}

  /** Runs `derive`, or resolves null when the waiting queue is full. */
  async run<T>(derive: () => Promise<T>): Promise<T | null> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
    } else {
      if (this.waiters.length >= this.maxWaiting) return null;
      // Inherit the releasing caller's slot directly so concurrent arrivals
      // cannot slip past the queue before our microtask resumes.
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    try {
      return await derive();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

function releaseInFlight(map: Map<string, number>, key: string) {
  const remaining = (map.get(key) ?? 1) - 1;
  if (remaining <= 0) map.delete(key);
  else map.set(key, remaining);
}

export function registerNativeAuthRoutes(
  app: Hono,
  runtime: NativeRuntime,
  access: NativeRouteAccess,
  security: ReturnType<typeof registerNativeRequestSecurity>,
  clearSigning: (sessionIds: readonly string[]) => void = () => {},
) {
  const { execute, withVault, syncProfiles, requireAuthenticatedSession } = access;
  const { secureCookie, isLoopbackClient, resolveClientIp } = security;
  const failures = new Map<string, { count: number; expiresAt: number }>();
  // Argon2 derivations run outside the vault semaphore; these in-flight
  // counters are reserved inside it so parallel attempts still count
  // against the same rate limits as serialized ones did.
  const derivationGate = new DerivationGate();
  const passwordInFlight = new Map<string, number>();
  const pinInFlight = new Map<string, number>();

  const closeSessionSockets = (sessionIds: readonly string[], reason: string) => {
    clearSigning(sessionIds);
    return runtime.runPromise(
      Effect.gen(function* () {
        const tickets = yield* WebSocketTickets;
        const connections = yield* WebSocketConnectionsService;
        for (const sessionId of sessionIds) {
          yield* tickets.invalidateBySessionId(sessionId);
          yield* connections.sendToSession(sessionId, {
            type: "session.status",
            session: { authenticated: false, user: null },
          });
          yield* connections.closeBySessionId(sessionId, 1008, reason);
        }
      }),
    );
  };

  app.get("/api/setup/status", async (c) =>
    c.json({
      needsSetup: await withVault((vault) => needsInitialSetup(vault)),
    }),
  );

  app.post("/api/setup/admin", async (c) => {
    const body = decodeNativeRequest(NativeInitialAdminInputSchema, await c.req.json());
    const user = await withVault((vault) => createInitialLocalAdmin(vault, body));
    await syncProfiles();
    return c.json({ ok: true, user }, 201);
  });

  app.get("/api/auth/profiles", async (c) => {
    const status = await execute(
      Effect.gen(function* () {
        return yield* (yield* VaultLifecycleService).status;
      }),
    );
    const exposeOnLan = status.state !== "restoring" && status.exposeProfilesOnLan;
    const profileSelectorEnabled = isLoopbackClient(c) || exposeOnLan;
    if (!profileSelectorEnabled) {
      await withVault(() => undefined);
      return c.json({ profiles: [], profileSelectorEnabled: false });
    }
    return c.json({
      profiles: await withVault((vault) => listAuthProfiles(vault)),
      profileSelectorEnabled: true,
    });
  });

  app.get("/api/session", async (c) => {
    const active = await withVault((vault) => readVaultSession(vault, c.req.raw.headers));
    return c.json(
      active ? { authenticated: true, user: active.user } : { authenticated: false, user: null },
    );
  });

  app.post("/api/auth/sign-in/pin", async (c) => {
    const body = decodeNativeRequest(signInWithPinInputSchema, await c.req.json());
    const meta = requestSessionMetadata(c, resolveClientIp);
    try {
      const prepared = await withVault((vault) => {
        const candidate = preparePinSignIn(vault, body.userId);
        if (
          candidate.failedAttempts + (pinInFlight.get(body.userId) ?? 0) >=
          USER_PIN_MAX_ATTEMPTS
        ) {
          vault.appendSystem(
            prepareSystemAudit(
              { type: "AuthenticationFailed.v1", actor: null, data: { status: 429 } },
              newId(),
            ),
            nativeSystemAuditReducer,
          );
          return null;
        }
        pinInFlight.set(body.userId, (pinInFlight.get(body.userId) ?? 0) + 1);
        return candidate;
      });
      if (!prepared)
        return c.json(
          { ok: false, error: "Acesso temporariamente bloqueado após tentativas repetidas." },
          429,
        );
      try {
        const valid = await derivationGate.run(() => verifyPreparedPin(prepared, body.pin));
        if (valid === null)
          return c.json(
            { ok: false, error: "Acesso temporariamente bloqueado após tentativas repetidas." },
            429,
          );
        const signed = await withVault((vault) => completePinSignIn(vault, prepared, valid, meta));
        await syncProfiles();
        c.header("Set-Cookie", buildSessionCookie(signed.token, { secure: secureCookie(c) }));
        return c.json({ ok: true, user: signed.user });
      } finally {
        releaseInFlight(pinInFlight, body.userId);
      }
    } catch (error) {
      await syncProfiles().catch(() => undefined);
      throw error;
    }
  });

  app.post("/api/auth/sign-in/password", async (c) => {
    const body = decodeNativeRequest(signInWithPasswordInputSchema, await c.req.json());
    const meta = requestSessionMetadata(c, resolveClientIp);
    const identifier =
      body.userId ??
      body.email?.trim().toLowerCase() ??
      body.identifier?.trim().toLowerCase() ??
      "default";
    const key = createHash("sha256").update(identifier).digest("hex");
    const prepared = await withVault((vault) => {
      const now = Date.now();
      for (const [entryKey, value] of failures) {
        if (value.expiresAt <= now) failures.delete(entryKey);
      }
      const inFlight = passwordInFlight.get(key) ?? 0;
      if (
        (failures.get(key)?.count ?? 0) + inFlight >= 5 ||
        (!failures.has(key) && inFlight === 0 && failures.size + passwordInFlight.size >= 1024)
      ) {
        vault.appendSystem(
          prepareSystemAudit(
            { type: "AuthenticationFailed.v1", actor: null, data: { status: 429 } },
            newId(),
          ),
          nativeSystemAuditReducer,
        );
        return null;
      }
      passwordInFlight.set(key, inFlight + 1);
      try {
        return preparePasswordSignIn(vault, body);
      } catch (error) {
        releaseInFlight(passwordInFlight, key);
        throw error;
      }
    });
    if (!prepared)
      return c.json(
        { ok: false, error: "Acesso temporariamente bloqueado após tentativas repetidas." },
        429,
      );
    try {
      const valid = await derivationGate.run(() => verifyPreparedPassword(prepared, body.password));
      if (valid === null)
        return c.json(
          { ok: false, error: "Acesso temporariamente bloqueado após tentativas repetidas." },
          429,
        );
      const signed = await withVault((vault) =>
        completePasswordSignIn(vault, prepared, valid, meta),
      );
      failures.delete(key);
      c.header("Set-Cookie", buildSessionCookie(signed.token, { secure: secureCookie(c) }));
      return c.json({ ok: true, user: signed.user });
    } catch (error) {
      // Only credential failures count; a vault locked mid-derivation is
      // not a guess.
      if (error instanceof AppError && error.status === 401)
        failures.set(key, {
          count: (failures.get(key)?.count ?? 0) + 1,
          expiresAt: Date.now() + 300000,
        });
      throw error;
    } finally {
      releaseInFlight(passwordInFlight, key);
    }
  });

  const handleLockSession = async (c: Context) => {
    const revoked = await withVault((vault) => signOutSession(vault, c.req.raw.headers));
    if (revoked) {
      await closeSessionSockets([revoked.sessionId], "Sessão encerrada");
    }
    c.header("Set-Cookie", buildClearSessionCookie({ secure: secureCookie(c) }));
    return c.json({ ok: true });
  };

  app.post("/api/auth/sign-out", handleLockSession);
  app.post("/api/auth/lock-session", handleLockSession);

  app.post("/api/auth/change-password", async (c) => {
    const body = decodeNativeRequest(changePasswordInputSchema, await c.req.json());
    const active = await requireAuthenticatedSession(c);
    const currentActor: NativeActor = {
      id: active.user.id,
      name: active.user.name,
      role: active.user.role,
    };
    const { revokedSessionIds } = await withVault((vault) =>
      changeOwnPassword(vault, currentActor, active.sessionId, body),
    );
    if (revokedSessionIds.length > 0) {
      await closeSessionSockets(revokedSessionIds, "Senha alterada");
    }
    return c.json({ ok: true });
  });

  app.post("/api/auth/pin", async (c) => {
    const body = decodeNativeRequest(setUserPinInputSchema, await c.req.json());
    const active = await requireAuthenticatedSession(c);
    const currentActor: NativeActor = {
      id: active.user.id,
      name: active.user.name,
      role: active.user.role,
    };
    const user = await withVault((vault) => setOwnPin(vault, currentActor, body));
    await syncProfiles();
    return c.json({ ok: true, user });
  });

  app.delete("/api/auth/pin", async (c) => {
    const body = decodeNativeRequest(removeUserPinInputSchema, await c.req.json());
    const active = await requireAuthenticatedSession(c);
    const currentActor: NativeActor = {
      id: active.user.id,
      name: active.user.name,
      role: active.user.role,
    };
    const user = await withVault((vault) => removeOwnPin(vault, currentActor, body));
    await syncProfiles();
    return c.json({ ok: true, user });
  });

  app.patch("/api/auth/profile", async (c) => {
    const body = decodeNativeRequest(updateMyProfileInputSchema, await c.req.json());
    const active = await requireAuthenticatedSession(c);
    const currentActor: NativeActor = {
      id: active.user.id,
      name: active.user.name,
      role: active.user.role,
    };
    const user = await withVault((vault) => updateOwnLocalProfile(vault, currentActor, body));
    await syncProfiles();
    return c.json({ ok: true, user });
  });

  app.all("/api/auth/*", (c) =>
    c.json({ ok: false, error: "Operação de autenticação não disponível." }, 403),
  );
}
