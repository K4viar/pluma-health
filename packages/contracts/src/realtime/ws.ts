import { Struct, Schema } from "effect";
import { sessionStatusSchema } from "../auth";
import { plumaServerEventSchema } from "./server-event";
import { isoDateTimeSchema } from "../shared";
import { UuidString } from "../schema";

export const webSocketTicketPath = "/api/ws-tickets";
export const webSocketTicketProtocol = "medsuite-ws.";
export const webSocketTicketTargetSchema = Schema.Union([
  Schema.Struct({ purpose: Schema.Literal("events") }),
  Schema.Struct({ purpose: Schema.Literal("encounter"), encounterId: UuidString }),
]);
export type WebSocketTicketTarget = typeof webSocketTicketTargetSchema.Type;

export const webSocketTicketSchema = Schema.Struct({
  ticket: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  expiresAt: isoDateTimeSchema,
});

const webSocketProtocolVersionSchema = Schema.Literal(2);

export const clientWebSocketMessageSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("connection.hello"),
    protocolVersion: webSocketProtocolVersionSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("ping"),
    nonce: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  }).mapFields(Struct.map(Schema.mutableKey)),
]);

const serverStatusMessageSchema = Schema.Struct({
  type: Schema.Literal("server.status"),
  status: Schema.Struct({
    ok: Schema.Boolean,
    databaseEncrypted: Schema.Literal(true),
    time: isoDateTimeSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
}).mapFields(Struct.map(Schema.mutableKey));

const serverEventWebSocketMessageSchema = Schema.Struct({
  type: Schema.Literal("server.event"),
  event: plumaServerEventSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const serverWebSocketMessageSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("connection.ready"),
    protocolVersion: Schema.Literal(2),
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("connection.error"),
    message: Schema.String,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("session.status"),
    session: sessionStatusSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  serverStatusMessageSchema,
  serverEventWebSocketMessageSchema,
  Schema.Struct({
    type: Schema.Literal("pong"),
    nonce: Schema.String,
  }).mapFields(Struct.map(Schema.mutableKey)),
]);

export type ServerWebSocketMessage = Schema.Schema.Type<typeof serverWebSocketMessageSchema>;
