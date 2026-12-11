import { TransportError } from "@pluma/contracts/errors";
import {
  webSocketTicketPath,
  webSocketTicketProtocol,
  webSocketTicketSchema,
  type WebSocketTicketTarget,
} from "@pluma/contracts/ws";
import { Schema } from "effect";
import { captureOperationAccess } from "../authorization/request-access";
import type { ClientHttpOptions } from "../rpc/client";
import { requestJson } from "../rpc/http";

const decode = Schema.decodeUnknownSync(webSocketTicketSchema, { onExcessProperty: "error" });
const ticketRoute = webSocketTicketPath.slice(1).split("/");

export function httpOrigin(address: string | URL) {
  const url = new URL(address);
  if (url.protocol === "wss:") url.protocol = "https:";
  if (url.protocol === "ws:") url.protocol = "http:";
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Endereço do servidor inválido.");
  return url.origin;
}

export async function requestWebSocketProtocols(
  address: string | URL,
  target: WebSocketTicketTarget,
  signal: AbortSignal,
  http?: ClientHttpOptions,
): Promise<string[]> {
  const scope = captureOperationAccess(httpOrigin(address), http?.accessEpoch);
  const ticket = decode(
    await scope.run(() =>
      requestJson(
        scope.base,
        ticketRoute,
        "$post",
        { json: target, signal, timeoutMs: 10_000 },
        http?.fetch,
        undefined,
        http?.run,
      ),
    ),
  );
  return [webSocketTicketProtocol + ticket.ticket];
}

export function isWebSocketTicketRefusal(error: unknown) {
  return (
    error instanceof TransportError &&
    error.status !== undefined &&
    [401, 403, 404, 423].includes(error.status)
  );
}
