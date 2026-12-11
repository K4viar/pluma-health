import type { ServerWebSocketMessage } from "@pluma/contracts/ws";
import { Effect } from "effect";
import { describe, expect, it } from "bun:test";
import {
  makeWebSocketConnections,
  type RegisteredWebSocketConnection,
} from "../src/services/websocket-connections";

describe("WebSocketConnectionsService", () => {
  it("registers, sends to, counts, and unregisters a session", async () => {
    const sent: ServerWebSocketMessage[] = [];
    const service = await Effect.runPromise(makeWebSocketConnections);
    const connection = makeConnection({ connectionId: "a-1", sessionId: "session-a", sent });

    await Effect.runPromise(service.register(connection));
    expect(await Effect.runPromise(service.countBySessionId("session-a"))).toBe(1);
    expect(
      await Effect.runPromise(service.sendToSession("session-a", { type: "pong", nonce: "1" })),
    ).toBe(1);
    expect(sent).toEqual([{ type: "pong", nonce: "1" }]);

    await Effect.runPromise(service.unregister(connection.connectionId));
    await Effect.runPromise(service.unregister(connection.connectionId));
    expect(await Effect.runPromise(service.countBySessionId("session-a"))).toBe(0);
  });

  it("closes only the selected session and does not close it twice", async () => {
    const closed: string[] = [];
    const service = await Effect.runPromise(makeWebSocketConnections);
    await Effect.runPromise(
      Effect.forEach(
        [
          makeConnection({ connectionId: "a-1", sessionId: "session-a", closed }),
          makeConnection({ connectionId: "a-2", sessionId: "session-a", closed }),
          makeConnection({ connectionId: "b-1", sessionId: "session-b", closed }),
        ],
        service.register,
        { discard: true },
      ),
    );

    expect(
      await Effect.runPromise(service.closeBySessionId("session-a", 1008, "Session revoked")),
    ).toBe(2);
    expect(await Effect.runPromise(service.closeBySessionId("session-a"))).toBe(0);
    expect(closed).toEqual(["a-1:1008:Session revoked", "a-2:1008:Session revoked"]);
    expect(await Effect.runPromise(service.countBySessionId("session-b"))).toBe(1);
  });

  it("closes every session of a user without affecting another user", async () => {
    const closed: string[] = [];
    const service = await Effect.runPromise(makeWebSocketConnections);
    await Effect.runPromise(
      Effect.forEach(
        [
          makeConnection({
            connectionId: "a-1",
            sessionId: "session-a",
            userId: "user-a",
            closed,
          }),
          makeConnection({
            connectionId: "a-2",
            sessionId: "session-b",
            userId: "user-a",
            closed,
          }),
          makeConnection({
            connectionId: "b-1",
            sessionId: "session-c",
            userId: "user-b",
            closed,
          }),
        ],
        service.register,
        { discard: true },
      ),
    );

    expect(await Effect.runPromise(service.closeByUserId("user-a", 1008, "Session revoked"))).toBe(
      2,
    );
    expect(closed).toHaveLength(2);
    expect(await Effect.runPromise(service.countBySessionId("session-c"))).toBe(1);
  });

  it("removes all connections before closing them during shutdown", async () => {
    const countsDuringClose: number[] = [];
    const service = await Effect.runPromise(makeWebSocketConnections);
    await Effect.runPromise(
      service.register(
        makeConnection({
          connectionId: "a-1",
          sessionId: "session-a",
          close: () =>
            Effect.flatMap(service.countBySessionId("session-a"), (count) =>
              Effect.sync(() => countsDuringClose.push(count)),
            ),
        }),
      ),
    );

    expect(await Effect.runPromise(service.closeAll(1001, "Server shutdown"))).toBe(1);
    expect(countsDuringClose).toEqual([0]);
    expect(await Effect.runPromise(service.closeAll())).toBe(0);
  });
});

function makeConnection({
  connectionId,
  sessionId,
  userId = "user-a",
  sent = [],
  closed = [],
  close,
}: {
  connectionId: string;
  sessionId: string;
  userId?: string;
  sent?: ServerWebSocketMessage[];
  closed?: string[];
  close?: RegisteredWebSocketConnection["close"];
}): RegisteredWebSocketConnection {
  return {
    connectionId,
    sessionId,
    userId,
    connectedAt: new Date(),
    send: (message) => Effect.sync(() => sent.push(message)),
    close:
      close ??
      ((code, reason) =>
        Effect.sync(() => closed.push(`${connectionId}:${String(code)}:${String(reason)}`))),
  };
}
