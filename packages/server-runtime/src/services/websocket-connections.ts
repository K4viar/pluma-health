import type { ServerWebSocketMessage } from "@medsuite/contracts/ws";
import { Context, Effect, Layer } from "effect";

export type WebSocketConnectionId = string;

export interface RegisteredWebSocketConnection {
  readonly connectionId: WebSocketConnectionId;
  readonly sessionId: string;
  readonly userId: string;
  readonly connectedAt: Date;
  readonly send: (message: ServerWebSocketMessage) => Effect.Effect<void>;
  readonly close: (code?: number, reason?: string) => Effect.Effect<void>;
}

export interface WebSocketConnectionsServiceShape {
  readonly register: (connection: RegisteredWebSocketConnection) => Effect.Effect<void>;
  readonly unregister: (connectionId: WebSocketConnectionId) => Effect.Effect<void>;
  readonly closeBySessionId: (
    sessionId: string,
    code?: number,
    reason?: string,
  ) => Effect.Effect<number>;
  readonly closeByUserId: (userId: string, code?: number, reason?: string) => Effect.Effect<number>;
  readonly closeAll: (code?: number, reason?: string) => Effect.Effect<number>;
  readonly sendToSession: (
    sessionId: string,
    message: ServerWebSocketMessage,
  ) => Effect.Effect<number>;
  readonly countBySessionId: (sessionId: string) => Effect.Effect<number>;
}

export class WebSocketConnectionsService extends Context.Service<
  WebSocketConnectionsService,
  WebSocketConnectionsServiceShape
>()("@pluma/WebSocketConnectionsService") {}

export const makeWebSocketConnections = Effect.sync<WebSocketConnectionsServiceShape>(() => {
  const connections = new Map<WebSocketConnectionId, RegisteredWebSocketConnection>();

  const closeWhere = (
    predicate: (connection: RegisteredWebSocketConnection) => boolean,
    code?: number,
    reason?: string,
  ) =>
    Effect.gen(function* () {
      const selected = yield* Effect.sync(() => {
        const matches: RegisteredWebSocketConnection[] = [];
        for (const [connectionId, connection] of connections) {
          if (predicate(connection)) {
            connections.delete(connectionId);
            matches.push(connection);
          }
        }
        return matches;
      });

      yield* Effect.forEach(
        selected,
        (connection) => connection.close(code, reason).pipe(Effect.catchCause(() => Effect.void)),
        { discard: true },
      );
      return selected.length;
    });

  return {
    register: (connection) =>
      Effect.sync(() => {
        connections.set(connection.connectionId, connection);
      }),
    unregister: (connectionId) =>
      Effect.sync(() => {
        connections.delete(connectionId);
      }),
    closeBySessionId: (sessionId, code, reason) =>
      closeWhere((connection) => connection.sessionId === sessionId, code, reason),
    closeByUserId: (userId, code, reason) =>
      closeWhere((connection) => connection.userId === userId, code, reason),
    closeAll: (code, reason) => closeWhere(() => true, code, reason),
    sendToSession: (sessionId, message) =>
      Effect.gen(function* () {
        const selected = yield* Effect.sync(() =>
          [...connections.values()].filter((connection) => connection.sessionId === sessionId),
        );
        yield* Effect.forEach(
          selected,
          (connection) => connection.send(message).pipe(Effect.catchCause(() => Effect.void)),
          { discard: true },
        );
        return selected.length;
      }),
    countBySessionId: (sessionId) =>
      Effect.sync(() => {
        let count = 0;
        for (const connection of connections.values()) {
          if (connection.sessionId === sessionId) {
            count += 1;
          }
        }
        return count;
      }),
  };
});

export const WebSocketConnectionsLive = Layer.effect(
  WebSocketConnectionsService,
  makeWebSocketConnections,
);
