import { Schema } from "effect";
import type { PlumaServerEvent } from "@pluma/contracts/server-event";
import { serverWebSocketMessageSchema } from "@pluma/contracts/ws";
import type { ServerWebSocketMessage } from "@pluma/contracts/ws";
import type { ClientHttpOptions } from "../rpc/client";
import type { ConnectionProfile, ConnectionStatus } from "./model";
import {
  httpOrigin,
  isWebSocketTicketRefusal,
  requestWebSocketProtocols,
} from "./websocket-ticket";

export interface ConnectionSocketEvent {
  readonly type: string;
  readonly data?: unknown;
  readonly code?: number;
}

interface ConnectionSocket {
  readonly readyState: number;
  close(code?: number, reason?: string): void;
  send(message: string): void;
  addEventListener(type: string, listener: (event: ConnectionSocketEvent) => void): void;
}

export interface WebSocketConstructor {
  readonly OPEN: number;
  new (url: URL, protocols: string[]): ConnectionSocket;
}

export type ServerRuntimeEvent =
  Exclude<ServerWebSocketMessage, { type: "server.event" }> | PlumaServerEvent;

export interface ConnectionSupervisor {
  start(): void;
  stop(): void;
  send(message: unknown): void;
  probeNow(): void;
  getStatus(): ConnectionStatus;
}

export interface CreateConnectionSupervisorInput {
  profile: ConnectionProfile;
  onStatus?: (status: ConnectionStatus) => void;
  onEvent?: (event: ServerRuntimeEvent) => void;
  webSocketCtor?: WebSocketConstructor;
  http?: ClientHttpOptions;
  reconnectBaseMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  probeTimeoutMs?: number;
  newNonce?: () => string;
}

const handshakeFrames = ["connection.ready", "session.status", "server.status"] as const;
type HandshakeFrame = (typeof handshakeFrames)[number];

interface Timer {
  handle?: ReturnType<typeof setTimeout>;
}

type SocketState =
  | {
      kind: "handshaking" | "handshake_error";
      socket: ConnectionSocket;
      timer: Timer;
      pending: readonly HandshakeFrame[];
      attempts: number;
    }
  | {
      kind: "connected";
      socket: ConnectionSocket;
      heartbeatTimer: Timer;
      liveness: { nonce: string; timer: Timer } | null;
    }
  | { kind: "socket_error"; socket: ConnectionSocket };

interface ClosingSocket {
  kind: "closing";
  socket: ConnectionSocket;
  attempts: number;
  status: "connecting" | "reconnecting" | "server-error";
}

type State =
  | { kind: "idle" }
  | { kind: "requesting_ticket"; request: AbortController; attempts: number }
  | SocketState
  | ClosingSocket
  | { kind: "backoff"; timer: Timer; attempts: number }
  | { kind: "ticket_error"; attempts: number }
  | { kind: "unavailable" }
  | { kind: "auth_error" }
  | { kind: "stopped" };

type SocketEvent = { socket: ConnectionSocket } & (
  | { kind: "socket_open" }
  | { kind: "socket_message"; data: unknown }
  | { kind: "socket_close"; code: number | undefined }
  | { kind: "socket_error" }
  | { kind: "handshake_timeout" }
  | { kind: "heartbeat_due"; timer: Timer; nonce: string }
  | { kind: "liveness_timeout"; timer: Timer }
  | { kind: "frame_delivered" }
);

type Event =
  | { kind: "start"; request: AbortController | undefined }
  | { kind: "stop" }
  | { kind: "probe_now"; nonce: string; request: AbortController }
  | { kind: "ticket_opened"; request: AbortController; socket: ConnectionSocket }
  | { kind: "ticket_failed"; request: AbortController; refused: boolean }
  | { kind: "retry_ticket" }
  | { kind: "backoff_elapsed"; timer: Timer; request: AbortController }
  | SocketEvent;

type Effect =
  | { kind: "request_ticket"; request: AbortController }
  | { kind: "watch_socket"; socket: ConnectionSocket; timer: Timer }
  | { kind: "wait_to_reconnect"; timer: Timer; attempts: number }
  | { kind: "schedule_heartbeat"; socket: ConnectionSocket; timer: Timer }
  | {
      kind: "send_liveness_ping";
      socket: ConnectionSocket;
      nonce: string;
      timer: Timer;
      mode: "heartbeat" | "probe";
    }
  | { kind: "abort_ticket"; request: AbortController }
  | { kind: "clear_timer"; timer: Timer }
  | { kind: "close_socket"; socket: ConnectionSocket; code?: number; reason?: string }
  | { kind: "send_hello"; socket: ConnectionSocket }
  | { kind: "publish_status" }
  | { kind: "publish_frame"; socket: ConnectionSocket; message: ServerRuntimeEvent }
  | { kind: "publish_session_loss" }
  | { kind: "retry_ticket" };

interface Transition {
  nextState: State;
  effects: readonly Effect[];
}

function openingStatus(attempts: number) {
  return attempts === 0 ? "connecting" : "reconnecting";
}

function connectionStatus(state: State): ConnectionStatus {
  switch (state.kind) {
    case "idle":
      return "idle";
    case "stopped":
      return "offline";
    case "auth_error":
      return "auth-error";
    case "ticket_error":
    case "unavailable":
    case "handshake_error":
    case "socket_error":
      return "server-error";
    case "backoff":
      return "reconnecting";
    case "closing":
      return state.status;
    case "requesting_ticket":
    case "handshaking":
      return openingStatus(state.attempts);
    case "connected":
      return "connected";
  }
  throw new Error("Estado de conexão desconhecido.", { cause: state satisfies never });
}

function requestTicket(request: AbortController, attempts: number): Transition {
  return {
    nextState: { kind: "requesting_ticket", request, attempts },
    effects: [{ kind: "publish_status" }, { kind: "request_ticket", request }],
  };
}

function backoff(attempts: number, cleanup: readonly Effect[] = []): Transition {
  const timer: Timer = {};
  return {
    nextState: { kind: "backoff", timer, attempts },
    effects: [
      ...cleanup,
      { kind: "publish_status" },
      { kind: "wait_to_reconnect", timer, attempts },
    ],
  };
}

function authError(cleanup: readonly Effect[] = [], socket?: ConnectionSocket): Transition {
  return {
    nextState: { kind: "auth_error" },
    effects: [
      ...cleanup,
      { kind: "publish_status" },
      { kind: "publish_session_loss" },
      ...(socket ? [{ kind: "close_socket" as const, socket }] : []),
    ],
  };
}

function timersFor(state: State): Effect[] {
  const effects: Effect[] = [];
  if ("timer" in state) effects.push({ kind: "clear_timer", timer: state.timer });
  if (state.kind === "connected") {
    effects.push({ kind: "clear_timer", timer: state.heartbeatTimer });
    if (state.liveness) effects.push({ kind: "clear_timer", timer: state.liveness.timer });
  }
  return effects;
}

function transition(state: State, event: Event): Transition {
  const unchanged = { nextState: state, effects: [] };
  switch (event.kind) {
    case "start":
      if (state.kind !== "idle" && state.kind !== "stopped") return unchanged;
      return event.request
        ? requestTicket(event.request, 0)
        : { nextState: { kind: "unavailable" }, effects: [{ kind: "publish_status" }] };
    case "stop": {
      const effects: Effect[] = timersFor(state);
      if (state.kind === "requesting_ticket") {
        effects.push({ kind: "abort_ticket", request: state.request });
      }
      if ("socket" in state && state.kind !== "closing") {
        effects.push({ kind: "close_socket", socket: state.socket });
      }
      return { nextState: { kind: "stopped" }, effects: [...effects, { kind: "publish_status" }] };
    }
    case "probe_now": {
      if (state.kind === "backoff") {
        return {
          nextState: {
            kind: "requesting_ticket",
            request: event.request,
            attempts: Math.max(1, state.attempts),
          },
          effects: [
            { kind: "clear_timer", timer: state.timer },
            { kind: "publish_status" },
            { kind: "request_ticket", request: event.request },
          ],
        };
      }
      if (state.kind !== "connected" || state.liveness !== null) return unchanged;
      const timer: Timer = {};
      return {
        nextState: {
          kind: "connected",
          socket: state.socket,
          heartbeatTimer: {},
          liveness: { nonce: event.nonce, timer },
        },
        effects: [
          { kind: "clear_timer", timer: state.heartbeatTimer },
          {
            kind: "send_liveness_ping",
            socket: state.socket,
            nonce: event.nonce,
            timer,
            mode: "probe",
          },
        ],
      };
    }
    case "ticket_opened": {
      if (state.kind !== "requesting_ticket" || state.request !== event.request) {
        return { nextState: state, effects: [{ kind: "close_socket", socket: event.socket }] };
      }
      const timer: Timer = {};
      return {
        nextState: {
          kind: "handshaking",
          socket: event.socket,
          timer,
          pending: handshakeFrames,
          attempts: state.attempts,
        },
        effects: [{ kind: "watch_socket", socket: event.socket, timer }],
      };
    }
    case "ticket_failed":
      if (state.kind !== "requesting_ticket" || state.request !== event.request) return unchanged;
      return event.refused
        ? authError()
        : {
            nextState: { kind: "ticket_error", attempts: state.attempts },
            effects: [{ kind: "publish_status" }, { kind: "retry_ticket" }],
          };
    case "retry_ticket":
      return state.kind === "ticket_error" ? backoff(state.attempts + 1) : unchanged;
    case "backoff_elapsed":
      return state.kind === "backoff" && state.timer === event.timer
        ? requestTicket(event.request, state.attempts)
        : unchanged;
    default:
      return "socket" in state && state.socket === event.socket
        ? transitionSocket(state, event)
        : unchanged;
  }
}

function transitionSocket(state: SocketState | ClosingSocket, event: SocketEvent): Transition {
  const unchanged = { nextState: state, effects: [] };
  const { socket } = state;
  const attempts = "attempts" in state ? state.attempts : 0;
  const cleanup = timersFor(state);
  if (event.kind === "socket_close") {
    return event.code === 1008 ? authError(cleanup) : backoff(attempts + 1, cleanup);
  }
  if (state.kind === "closing") return unchanged;
  switch (event.kind) {
    case "socket_open":
      return { nextState: state, effects: [{ kind: "send_hello", socket }] };
    case "socket_error":
      return {
        nextState: socketError(state),
        effects: [...(state.kind === "connected" ? cleanup : []), { kind: "publish_status" }],
      };
    case "handshake_timeout":
      return "timer" in state
        ? {
            nextState: {
              kind: "closing",
              socket,
              attempts,
              status: state.kind === "handshake_error" ? "server-error" : openingStatus(attempts),
            },
            effects: [
              { kind: "close_socket", socket, code: 4000, reason: "Tempo de resposta esgotado." },
            ],
          }
        : unchanged;
    case "heartbeat_due": {
      if (
        state.kind !== "connected" ||
        state.heartbeatTimer !== event.timer ||
        state.liveness !== null
      ) {
        return unchanged;
      }
      const timer: Timer = {};
      return {
        nextState: {
          ...state,
          liveness: { nonce: event.nonce, timer },
        },
        effects: [
          {
            kind: "send_liveness_ping",
            socket,
            nonce: event.nonce,
            timer,
            mode: "heartbeat",
          },
        ],
      };
    }
    case "liveness_timeout": {
      if (state.kind !== "connected" || state.liveness?.timer !== event.timer) return unchanged;
      return backoff(1, [
        ...cleanup,
        { kind: "close_socket", socket, code: 4001, reason: "Sem resposta do servidor." },
      ]);
    }
    case "socket_message": {
      const parsed = Schema.decodeUnknownResult(serverWebSocketMessageSchema)(
        parseMessage(event.data),
      );
      if (parsed._tag === "Failure") {
        return {
          nextState: { kind: "closing", socket, attempts, status: "server-error" },
          effects: [
            ...cleanup,
            { kind: "publish_status" },
            { kind: "close_socket", socket, code: 4002, reason: "Protocolo incompatível." },
          ],
        };
      }
      const frame = parsed.success;
      const message = frame.type === "server.event" ? frame.event : frame;
      if (
        isAuthenticationError(message) ||
        (message.type === "session.status" &&
          (!message.session.authenticated || !message.session.user))
      ) {
        return authError(cleanup, socket);
      }
      if ("pending" in state) {
        return {
          nextState: {
            ...state,
            pending: state.pending.filter((type) => type !== message.type),
          },
          effects: [{ kind: "publish_frame", socket, message }],
        };
      }
      if (state.kind === "connected") {
        if (
          message.type === "pong" &&
          state.liveness !== null &&
          message.nonce === state.liveness.nonce
        ) {
          const heartbeatTimer: Timer = {};
          return {
            nextState: { kind: "connected", socket, heartbeatTimer, liveness: null },
            effects: [
              ...cleanup,
              { kind: "publish_frame", socket, message },
              { kind: "schedule_heartbeat", socket, timer: heartbeatTimer },
            ],
          };
        }
        if (state.liveness === null) {
          const heartbeatTimer: Timer = {};
          return {
            nextState: { ...state, heartbeatTimer },
            effects: [
              { kind: "clear_timer", timer: state.heartbeatTimer },
              { kind: "publish_frame", socket, message },
              { kind: "schedule_heartbeat", socket, timer: heartbeatTimer },
            ],
          };
        }
      }
      return {
        nextState: state,
        effects: [{ kind: "publish_frame", socket, message }],
      };
    }
    case "frame_delivered": {
      if ("pending" in state ? state.pending.length > 0 : state.kind === "connected") {
        return unchanged;
      }
      const heartbeatTimer: Timer = {};
      return {
        nextState: { kind: "connected", socket, heartbeatTimer, liveness: null },
        effects: [
          ...cleanup,
          { kind: "publish_status" },
          { kind: "schedule_heartbeat", socket, timer: heartbeatTimer },
        ],
      };
    }
  }
  throw new Error("Evento de conexão desconhecido.", { cause: event satisfies never });
}

function socketError(state: SocketState): SocketState {
  return "timer" in state
    ? { ...state, kind: "handshake_error" }
    : { kind: "socket_error", socket: state.socket };
}

export function createConnectionSupervisor(
  input: CreateConnectionSupervisorInput,
): ConnectionSupervisor {
  const WebSocketCtor = input.webSocketCtor ?? globalThis.WebSocket;
  const reconnectBaseMs = input.reconnectBaseMs ?? 1000;
  const heartbeatIntervalMs = input.heartbeatIntervalMs ?? 25_000;
  const heartbeatTimeoutMs = input.heartbeatTimeoutMs ?? 10_000;
  const probeTimeoutMs = input.probeTimeoutMs ?? Math.min(5_000, heartbeatTimeoutMs);
  let nonceSeq = 0;
  const nextNonce = () => input.newNonce?.() ?? `hb-${++nonceSeq}`;
  let state: State = { kind: "idle" };

  async function openSocket(request: AbortController) {
    let socket: ConnectionSocket;
    try {
      const url = new URL("/ws", input.profile.wsBaseUrl);
      if (
        (url.protocol !== "ws:" && url.protocol !== "wss:") ||
        httpOrigin(url) !== httpOrigin(input.profile.httpBaseUrl)
      ) {
        dispatch({ kind: "ticket_failed", request, refused: true });
        return;
      }
      const protocols = await requestWebSocketProtocols(
        input.profile.httpBaseUrl,
        { purpose: "events" },
        request.signal,
        input.http,
      );
      if (request.signal.aborted) return;
      socket = new WebSocketCtor(url, protocols);
    } catch (error) {
      dispatch({ kind: "ticket_failed", request, refused: isWebSocketTicketRefusal(error) });
      return;
    }
    dispatch({ kind: "ticket_opened", request, socket });
  }

  function dispatch(event: Event) {
    const { nextState, effects } = transition(state, event);
    state = nextState;
    for (const effect of effects) {
      switch (effect.kind) {
        case "request_ticket":
          if (state === nextState) void openSocket(effect.request);
          break;
        case "watch_socket": {
          const { socket, timer } = effect;
          timer.handle = setTimeout(() => dispatch({ kind: "handshake_timeout", socket }), 15_000);
          socket.addEventListener("open", () => dispatch({ kind: "socket_open", socket }));
          socket.addEventListener("message", ({ data }) =>
            dispatch({ kind: "socket_message", socket, data }),
          );
          socket.addEventListener("close", ({ code }) =>
            dispatch({ kind: "socket_close", socket, code }),
          );
          socket.addEventListener("error", () => dispatch({ kind: "socket_error", socket }));
          break;
        }
        case "wait_to_reconnect": {
          if (state !== nextState) break;
          const delay = Math.min(reconnectBaseMs * 2 ** (effect.attempts - 1), 30_000);
          effect.timer.handle = setTimeout(
            () =>
              dispatch({
                kind: "backoff_elapsed",
                timer: effect.timer,
                request: new AbortController(),
              }),
            delay,
          );
          break;
        }
        case "schedule_heartbeat": {
          if (state !== nextState || heartbeatIntervalMs <= 0) break;
          effect.timer.handle = setTimeout(
            () =>
              dispatch({
                kind: "heartbeat_due",
                socket: effect.socket,
                timer: effect.timer,
                nonce: nextNonce(),
              }),
            heartbeatIntervalMs,
          );
          break;
        }
        case "send_liveness_ping": {
          if (state !== nextState) break;
          const duration = effect.mode === "probe" ? probeTimeoutMs : heartbeatTimeoutMs;
          if (effect.socket.readyState !== WebSocketCtor.OPEN) {
            dispatch({ kind: "liveness_timeout", socket: effect.socket, timer: effect.timer });
            break;
          }
          effect.timer.handle = setTimeout(
            () =>
              dispatch({
                kind: "liveness_timeout",
                socket: effect.socket,
                timer: effect.timer,
              }),
            duration,
          );
          try {
            effect.socket.send(JSON.stringify({ type: "ping", nonce: effect.nonce }));
          } catch {
            clearTimeout(effect.timer.handle);
            dispatch({ kind: "liveness_timeout", socket: effect.socket, timer: effect.timer });
          }
          break;
        }
        case "abort_ticket":
          effect.request.abort();
          break;
        case "clear_timer":
          clearTimeout(effect.timer.handle);
          break;
        case "close_socket":
          effect.socket.close(effect.code, effect.reason);
          break;
        case "send_hello":
          effect.socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 }));
          break;
        case "publish_status":
          if (state === nextState) input.onStatus?.(connectionStatus(state));
          break;
        case "publish_frame":
          input.onEvent?.(effect.message);
          dispatch({ kind: "frame_delivered", socket: effect.socket });
          break;
        case "publish_session_loss":
          input.onEvent?.({
            type: "session.status",
            session: { authenticated: false, user: null },
          });
          break;
        case "retry_ticket":
          if (state === nextState) dispatch({ kind: "retry_ticket" });
          break;
      }
    }
  }

  return {
    start() {
      dispatch({ kind: "start", request: WebSocketCtor ? new AbortController() : undefined });
    },
    stop() {
      dispatch({ kind: "stop" });
    },
    send(message) {
      if (state.kind === "connected" && state.socket.readyState === WebSocketCtor.OPEN) {
        state.socket.send(JSON.stringify(message));
      }
    },
    probeNow() {
      dispatch({ kind: "probe_now", nonce: nextNonce(), request: new AbortController() });
    },
    getStatus() {
      return connectionStatus(state);
    },
  };
}

function isAuthenticationError(message: ServerRuntimeEvent): boolean {
  return (
    message.type === "connection.error" && /auth|sess[ãa]o|credencial|login/iu.test(message.message)
  );
}

function parseMessage(data: unknown): unknown {
  if (typeof data !== "string") {
    return null;
  }

  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}
