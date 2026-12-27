import type { ServerWebSocketMessage } from "@pluma/contracts/ws";
import { Context, Effect, Layer } from "effect";

export type WebSocketConnectionId = string;

export interface RegisteredWebSocketConnection {
  readonly connectionId: WebSocketConnectionId;
  readonly sessionId: string;
  readonly userId: string;
  readonly connectedAt: Date;
  readonly isLoopback?: boolean;
  readonly purpose?: "events" | "encounter";
  readonly send: (message: ServerWebSocketMessage) => Effect.Effect<void>;
  readonly close: (code?: number, reason?: string) => Effect.Effect<void>;
}

export interface ActiveWebSocketSummary {
  readonly totalConnections: number;
  readonly remoteConnections: number;
  readonly distinctSessions: number;
  readonly distinctUsers: number;
  readonly encounterConnections: number;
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
  readonly activeSummary: () => Effect.Effect<ActiveWebSocketSummary>;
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
    activeSummary: () =>
      Effect.sync(() => {
        const sessions = new Set<string>();
        const users = new Set<string>();
        let remoteConnections = 0;
        let encounterConnections = 0;
        for (const connection of connections.values()) {
          sessions.add(connection.sessionId);
          users.add(connection.userId);
          if (connection.isLoopback === false) remoteConnections += 1;
          if (connection.purpose === "encounter") encounterConnections += 1;
        }
        return {
          totalConnections: connections.size,
          remoteConnections,
          distinctSessions: sessions.size,
          distinctUsers: users.size,
          encounterConnections,
        };
      }),
  };
});

export const WebSocketConnectionsLive = Layer.effect(
  WebSocketConnectionsService,
  makeWebSocketConnections,
);
