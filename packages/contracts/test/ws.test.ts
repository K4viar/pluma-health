import { Schema } from "effect";
import type { PlumaServerEvent } from "@medsuite/contracts/server-event";
import { clientWebSocketMessageSchema, serverWebSocketMessageSchema } from "@medsuite/contracts/ws";
import { expect, it } from "bun:test";

it("validates WebSocket v2 server envelopes and requires an explicit v2 hello", () => {
  const event: PlumaServerEvent = {
    type: "pairing.token.created",
    tokenId: "00000000-0000-4000-8000-000000000001",
    expiresAt: "2026-07-10T12:00:00.000Z",
  };
  expect(
    Schema.decodeUnknownSync(serverWebSocketMessageSchema)({ type: "server.event", event }),
  ).toMatchObject({ type: "server.event", event });

  expect(
    Schema.decodeUnknownResult(clientWebSocketMessageSchema)({
      type: "connection.hello",
      protocolVersion: 2,
    })._tag,
  ).toBe("Success");
  expect(
    Schema.decodeUnknownResult(clientWebSocketMessageSchema)({
      type: "connection.hello",
      protocolVersion: 1,
    })._tag,
  ).toBe("Failure");
  expect(
    Schema.decodeUnknownResult(clientWebSocketMessageSchema)({ type: "connection.hello" })._tag,
  ).toBe("Failure");
});
