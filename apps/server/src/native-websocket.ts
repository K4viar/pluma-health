import { upgradeWebSocket } from "@hono/bun";
import type { Context, Hono } from "hono";
import type { WSContext } from "hono/ws";
import { Cause, Deferred, Effect, Exit, Fiber, Stream, Schema } from "effect";
import { WebSocketTickets, type NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { EventBusService } from "@pluma/server-runtime/events";
import type { PublishedServerEvent } from "@pluma/server-runtime/events";
import { WebSocketConnectionsService } from "@pluma/server-runtime/websocket-connections";
import { clientWebSocketMessageSchema, serverWebSocketMessageSchema } from "@pluma/contracts/ws";
import type { ServerWebSocketMessage, WebSocketTicketTarget } from "@pluma/contracts/ws";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import type { VaultSessionInfo } from "@pluma/server-runtime/native-auth";

const target: WebSocketTicketTarget = { purpose: "events" };
const decodeServerMessage = Schema.decodeUnknownSync(serverWebSocketMessageSchema);
const decodeClientMessage = Schema.decodeUnknownSync(clientWebSocketMessageSchema);

const receptionScheduleEntityTypes = new Set([
  "appointment",
  "waitlistEntry",
  "clinicLocation",
  "clinicService",
  "scheduleAvailability",
  "scheduleBlock",
  "holidayPreference",
]);

const allowed = (event: PublishedServerEvent, session: VaultSessionInfo) => {
  const canReadRecords = roleHasPermission(session.user.role, "records:read");
  if (!canReadRecords) {
    if (event.event.type === "server.ready" || event.event.type === "vault.security.changed")
      return true;
    if (event.event.type !== "record.changed" || event.event.draft) return false;
    const { audience } = event;
    const { entityType } = event.event;
    if (entityType === "notificationAlert") {
      return audience.type === "user" && audience.userId === session.user.id;
    }
    if (entityType === "patient") {
      return (
        roleHasPermission(session.user.role, "patients:read") &&
        audience.type === "permission" &&
        (audience.permission === "records:read" || audience.permission === "patients:read")
      );
    }
    if (receptionScheduleEntityTypes.has(entityType)) {
      return (
        roleHasPermission(session.user.role, "schedule:read") &&
        audience.type === "permission" &&
        (audience.permission === "records:read" || audience.permission === "schedule:read")
      );
    }
    return false;
  }
  if (
    event.event.type === "record.changed" &&
    event.event.draft &&
    event.event.draft.authorUserId !== session.user.id
  )
    return false;
  const audience = event.audience;
  return (
    audience.type === "broadcast" ||
    (audience.type === "session" && audience.sessionId === session.sessionId) ||
    (audience.type === "user" && audience.userId === session.user.id) ||
    (audience.type === "permission" && roleHasPermission(session.user.role, audience.permission))
  );
};

export function registerNativeWebSocket(
  app: Hono,
  input: {
    runtime: NativeRuntime;
    origins: ReadonlySet<string>;
    isLoopback: (c: Context) => boolean;
  },
): void {
  app.get(
    "/ws",
    upgradeWebSocket(async (c) => {
      if (!input.origins.has(c.req.header("origin") ?? ""))
        throw new AppError("Origem não autorizada.", 403);
      const isLoopback = input.isLoopback(c);
      const headers = new Headers(c.req.raw.headers);
      const run = async <A, E>(program: Effect.Effect<A, E, WebSocketTickets>) => {
        const result = await input.runtime.runPromiseExit(program);
        if (Exit.isFailure(result)) throw Cause.squash(result.cause);
        return result.value;
      };
      const initial = await run(
        Effect.flatMap(WebSocketTickets, (tickets) => tickets.consume(headers, target)),
      );
      headers.delete("sec-websocket-protocol");
      const id = newId();
      let closed = false,
        ready = false,
        pending = false,
        checking = false;
      let subscription: Fiber.Fiber<void, unknown> | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      const send = (socket: WSContext, message: ServerWebSocketMessage) => {
        if (!closed) socket.send(JSON.stringify(decodeServerMessage(message)));
      };
      const current = async () => {
        const session = await run(
          Effect.flatMap(WebSocketTickets, (tickets) => tickets.current(headers)),
        );
        if (
          session.sessionId !== initial.sessionId ||
          session.vaultAccessId !== initial.vaultAccessId ||
          session.user.id !== initial.user.id ||
          session.user.role !== initial.user.role
        )
          throw new AppError("Sessão encerrada.", 401);
        return session;
      };

      const subscribe = async (socket: WSContext) => {
        const started = Deferred.makeUnsafe<void, unknown>();
        subscription = input.runtime.runFork(
          Effect.scoped(
            Effect.gen(function* () {
              const stream = yield* (yield* EventBusService).subscribe();
              yield* Deferred.succeed(started, undefined);
              yield* Stream.runForEach(stream, (message) =>
                Effect.tryPromise({
                  try: async () => {
                    if (closed || !ready) return;
                    // Skip vault session reads on sockets that cannot match
                    // user- or session-scoped audiences.
                    if (
                      (message.audience.type === "session" &&
                        message.audience.sessionId !== initial.sessionId) ||
                      (message.audience.type === "user" &&
                        message.audience.userId !== initial.user.id)
                    )
                      return;
                    const session = await current();
                    if (allowed(message, session))
                      send(socket, { type: "server.event", event: message.event });
                  },
                  catch: (error) => error,
                }),
              );
            }),
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                yield* Deferred.failCause(started, cause);
                yield* Effect.sync(() => {
                  if (!closed) socket.close(1008, "Sessão indisponível");
                });
              }),
            ),
          ),
        );
        await input.runtime.runPromise(Deferred.await(started));
      };
      return {
        onOpen: (_event, socket) => {
          void input.runtime
            .runPromise(
              Effect.gen(function* () {
                yield* (yield* WebSocketConnectionsService).register({
                  connectionId: id,
                  sessionId: initial.sessionId,
                  userId: initial.user.id,
                  connectedAt: new Date(),
                  isLoopback,
                  purpose: "events",
                  send: (message) => Effect.sync(() => send(socket, message)),
                  close: (code, reason) => Effect.sync(() => socket.close(code, reason)),
                });
              }),
            )
            .then(async () => {
              if (closed)
                return input.runtime.runPromise(
                  Effect.gen(function* () {
                    yield* (yield* WebSocketConnectionsService).unregister(id);
                  }),
                );
              await current();
              return undefined;
            })
            .catch(() => socket.close(1008, "Sessão encerrada"));
        },
        onMessage: (event, socket) => {
          if (pending || typeof event.data !== "string" || Buffer.byteLength(event.data) > 4096) {
            socket.close(1008, "Mensagem inválida");
            return;
          }
          let message;
          try {
            message = decodeClientMessage(JSON.parse(event.data));
          } catch {
            send(socket, { type: "connection.error", message: "Protocolo incompatível." });
            socket.close(1008, "Protocolo incompatível");
            return;
          }
          pending = true;
          void (async () => {
            const session = await current();
            if (message.type === "connection.hello") {
              if (ready) throw new AppError("Protocolo incompatível.", 400);
              await subscribe(socket);
              ready = true;
              send(socket, { type: "connection.ready", protocolVersion: 2 });
              send(socket, {
                type: "session.status",
                session: { authenticated: true, user: session.user },
              });
              send(socket, {
                type: "server.status",
                status: { ok: true, databaseEncrypted: true, time: new Date().toISOString() },
              });
              timer = setInterval(() => {
                if (checking || closed) return;
                checking = true;
                void current()
                  .catch(() => socket.close(1008, "Sessão encerrada"))
                  .finally(() => {
                    checking = false;
                  });
              }, 15000);
              timer.unref();
            } else {
              if (!ready) throw new AppError("Protocolo incompatível.", 400);
              send(socket, { type: "pong", nonce: message.nonce });
            }
          })()
            .catch(() => {
              if (!closed) socket.close(1008, "Sessão indisponível");
            })
            .finally(() => {
              pending = false;
            });
        },
        onClose: () => {
          closed = true;
          headers.delete("cookie");
          if (timer) clearInterval(timer);
          if (subscription) Effect.runFork(Fiber.interrupt(subscription));
          void input.runtime
            .runPromise(
              Effect.gen(function* () {
                yield* (yield* WebSocketConnectionsService).unregister(id);
              }),
            )
            .catch(() => undefined);
        },
        onError: (_event, socket) => socket.close(1011, "Conexão indisponível"),
      };
    }),
  );
}
