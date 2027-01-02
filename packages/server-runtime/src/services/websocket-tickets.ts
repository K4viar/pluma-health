import { createHash, randomBytes } from "node:crypto";
import { webSocketTicketProtocol, type WebSocketTicketTarget } from "@pluma/contracts/ws";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { AppError } from "@pluma/shared/errors";
import { Clock, Context, Effect, Layer } from "effect";
import { readVaultSession } from "../auth/local-auth";
import { EncounterCollaboration } from "./encounter-collaboration";
import { vaultAccessId } from "./encounter-identity";
import { VaultLifecycleService } from "./vault-lifecycle";

const ticketTtlMs = 30_000;
const maxPendingTickets = 128;
const maxPendingPerSession = 8;

function unavailable() {
  return new AppError("Autorização WebSocket inválida ou expirada.", 401);
}

function digest(ticket: string) {
  return createHash("sha256").update(ticket).digest("base64url");
}

function audience(headers: Headers, target: WebSocketTicketTarget) {
  return JSON.stringify([
    headers.get("origin"),
    headers.get("host"),
    target.purpose,
    target.purpose === "encounter" ? target.encounterId : null,
  ]);
}

const makeWebSocketTickets = Effect.gen(function* () {
  const vaults = yield* VaultLifecycleService;
  const collaboration = yield* EncounterCollaboration;
  const clock = yield* Clock.Clock;
  const pending = new Map<
    string,
    {
      readonly sessionId: string;
      readonly userId: string;
      readonly role: string;
      readonly vaultAccessId: string;
      readonly audience: string;
      readonly expiresAt: number;
      readonly monotonicDeadline: bigint;
    }
  >();
  const clear = Effect.sync(() => pending.clear());
  const invalidateByUserId = (userId: string) =>
    Effect.sync(() => {
      for (const [key, saved] of pending) {
        if (saved.userId === userId) pending.delete(key);
      }
    });
  const invalidateBySessionId = (sessionId: string) =>
    Effect.sync(() => {
      for (const [key, saved] of pending) {
        if (saved.sessionId === sessionId) pending.delete(key);
      }
    });
  yield* Effect.addFinalizer(() => clear);

  function usingSession<A>(
    headers: Headers,
    use: (
      session: NonNullable<ReturnType<typeof readVaultSession>> & { vaultAccessId: string },
    ) => A,
  ) {
    return vaults.withVault((vault) =>
      Effect.try({
        try: () => {
          const session = readVaultSession(vault, headers);
          if (!session) throw new AppError("Autenticação necessária.", 401);
          return use({ ...session, vaultAccessId: vaultAccessId(vault) });
        },
        catch: (error) => error,
      }),
    );
  }
  const current = (headers: Headers) => usingSession(headers, (session) => session);

  const mint = (headers: Headers, target: WebSocketTicketTarget) =>
    Effect.gen(function* () {
      const checked = yield* current(headers);
      if (target.purpose === "encounter") {
        if (!roleHasPermission(checked.user.role, "records:read"))
          return yield* Effect.fail(new AppError("Permissão insuficiente.", 403));
        const scope = yield* collaboration.check(checked.user, target.encounterId, false);
        if (scope.vaultId !== checked.vaultAccessId) return yield* Effect.fail(unavailable());
      } else if (
        !roleHasPermission(checked.user.role, "records:read") &&
        !roleHasPermission(checked.user.role, "patients:read") &&
        !roleHasPermission(checked.user.role, "schedule:read")
      ) {
        return yield* Effect.fail(new AppError("Permissão insuficiente.", 403));
      }
      return yield* usingSession(headers, (session) => {
        if (
          session.sessionId !== checked.sessionId ||
          session.vaultAccessId !== checked.vaultAccessId ||
          session.user.role !== checked.user.role
        )
          throw unavailable();
        const now = Date.now();
        const monotonicNow = clock.monotonicTimeNanosUnsafe();
        let sessionTickets = 0;
        for (const [key, saved] of pending) {
          if (
            saved.expiresAt <= now ||
            saved.monotonicDeadline <= monotonicNow ||
            saved.vaultAccessId !== session.vaultAccessId
          )
            pending.delete(key);
          else if (saved.sessionId === session.sessionId) sessionTickets++;
        }
        if (pending.size >= maxPendingTickets || sessionTickets >= maxPendingPerSession)
          throw new AppError("Limite de autorizações WebSocket. Tente novamente.", 429);
        const expiresAt = Math.min(session.expiresAt, now + ticketTtlMs);
        const ticket = randomBytes(32).toString("base64url");
        pending.set(digest(ticket), {
          expiresAt,
          monotonicDeadline: monotonicNow + BigInt(expiresAt - now) * 1_000_000n,
          vaultAccessId: session.vaultAccessId,
          sessionId: session.sessionId,
          userId: session.user.id,
          role: session.user.role,
          audience: audience(headers, target),
        });
        return { ticket, expiresAt: new Date(expiresAt).toISOString() };
      });
    });

  const consume = (headers: Headers, target: WebSocketTicketTarget) =>
    usingSession(headers, (session) => {
      const protocol = headers.get("sec-websocket-protocol");
      const ticket = protocol?.startsWith(webSocketTicketProtocol)
        ? protocol.slice(webSocketTicketProtocol.length)
        : null;
      if (!ticket || !/^[A-Za-z0-9_-]{43}$/u.test(ticket)) throw unavailable();
      const key = digest(ticket);
      const saved = pending.get(key);
      if (
        !saved ||
        saved.expiresAt <= Date.now() ||
        saved.monotonicDeadline <= clock.monotonicTimeNanosUnsafe()
      ) {
        pending.delete(key);
        throw unavailable();
      }
      if (
        saved.vaultAccessId !== session.vaultAccessId ||
        saved.sessionId !== session.sessionId ||
        saved.userId !== session.user.id ||
        saved.role !== session.user.role ||
        saved.audience !== audience(headers, target)
      )
        throw unavailable();
      pending.delete(key);
      return session;
    });
  return { mint, consume, current, clear, invalidateByUserId, invalidateBySessionId };
});

export class WebSocketTickets extends Context.Service<
  WebSocketTickets,
  Effect.Success<typeof makeWebSocketTickets>
>()("@pluma/WebSocketTickets") {
  static readonly layer = Layer.effect(this, makeWebSocketTickets);
}
