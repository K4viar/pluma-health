import type { Context, Hono } from "hono";
import { Effect, Schema } from "effect";
import {
  createUserInputSchema,
  resetUserPasswordInputSchema,
  sessionListOutputSchema,
  updateUserRoleInputSchema,
} from "@pluma/contracts/auth";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { ActorIdString } from "@pluma/contracts/schema";
import { AppError } from "@pluma/shared/errors";
import {
  createLocalUser,
  deleteLocalUser,
  listLocalUserSessions,
  listLocalUsers,
  resetLocalUserPassword,
  revokeLocalSessionById,
  updateLocalUserRole,
} from "@pluma/server-runtime/native-auth";
import { WebSocketTickets, type NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { WebSocketConnectionsService } from "@pluma/server-runtime/websocket-connections";
import type { Vault } from "@pluma/vault-store";

type Access = <A>(
  c: Context,
  work: (vault: Vault, actor: NativeActor) => Promise<A> | A,
) => Promise<A>;

function identifier(c: Context) {
  return Schema.decodeUnknownSync(ActorIdString)(c.req.param("id"));
}

export function registerNativeUserRoutes(
  app: Hono,
  input: {
    access: Access;
    runtime: NativeRuntime;
    syncProfiles: () => Promise<void>;
    clearSigning?: (ids: readonly string[]) => void;
    clearUserSigning?: (userId: string) => void;
  },
): void {
  const closeSessions = (ids: readonly string[], reason: string) => {
    input.clearSigning?.(ids);
    return input.runtime.runPromise(
      Effect.gen(function* () {
        const tickets = yield* WebSocketTickets;
        const connections = yield* WebSocketConnectionsService;
        for (const id of ids) {
          yield* tickets.invalidateBySessionId(id);
          yield* connections.sendToSession(id, {
            type: "session.status",
            session: { authenticated: false, user: null },
          });
          yield* connections.closeBySessionId(id, 1008, reason);
        }
      }),
    );
  };

  app.get("/api/users", async (c) =>
    c.json({
      users: await input.access(c, (vault) => listLocalUsers(vault)),
    }),
  );

  app.post("/api/users", async (c) => {
    const data = Schema.decodeUnknownSync(createUserInputSchema)(await c.req.json());
    const user = await input.access(c, (vault, actor) => createLocalUser(vault, actor, data));
    await input.syncProfiles();
    return c.json({ users: [user] }, 201);
  });

  app.patch("/api/users/:id", async (c) => {
    const id = identifier(c);
    const data = Schema.decodeUnknownSync(updateUserRoleInputSchema)(await c.req.json());
    const user = await input.access(c, (vault, actor) =>
      updateLocalUserRole(vault, actor, id, data.role),
    );
    input.clearUserSigning?.(id);
    await input.syncProfiles();
    await input.runtime.runPromise(
      Effect.gen(function* () {
        yield* (yield* WebSocketTickets).invalidateByUserId(id);
        yield* (yield* WebSocketConnectionsService).closeByUserId(id, 1008, "Permissões alteradas");
      }),
    );
    return c.json({ users: [user] });
  });

  app.delete("/api/users/:id", async (c) => {
    const id = identifier(c);
    const { revokedSessionIds } = await input.access(c, (vault, actor) => {
      if (actor.id === id) {
        throw new AppError("Não é possível remover a própria conta.", 400);
      }
      return deleteLocalUser(vault, actor, id);
    });
    input.clearUserSigning?.(id);
    await input.syncProfiles();
    await closeSessions(revokedSessionIds, "Usuário removido");
    return c.json({ ok: true });
  });

  app.get("/api/users/:id/sessions", async (c) =>
    c.json(
      await input.access(c, (vault) =>
        Schema.decodeUnknownSync(sessionListOutputSchema)({
          sessions: listLocalUserSessions(vault, identifier(c)),
        }),
      ),
    ),
  );

  app.post("/api/users/:id/reset-password", async (c) => {
    const id = identifier(c);
    const data = Schema.decodeUnknownSync(resetUserPasswordInputSchema)(await c.req.json());
    const { revokedSessionIds } = await input.access(c, (vault, actor) =>
      resetLocalUserPassword(vault, actor, id, data),
    );
    await input.syncProfiles();
    await closeSessions(revokedSessionIds, "Senha redefinida");
    return c.json({ ok: true });
  });

  app.delete("/api/users/sessions/:id", async (c) => {
    const id = identifier(c);
    await input.access(c, (vault, actor) => revokeLocalSessionById(vault, actor, id));
    await closeSessions([id], "Sessão revogada");
    return c.json({ ok: true });
  });
}
