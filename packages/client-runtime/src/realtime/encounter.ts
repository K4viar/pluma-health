import { Schema } from "effect";
import {
  EncounterClientControl,
  EncounterServerMessage,
  encounterBinaryKind as tags,
  type EncounterClientRole,
  type EncounterMicCommandAction,
  type EncounterMicCommandPayload,
} from "@pluma/contracts/realtime/protocol";
import {
  yjsDiffFrame,
  type PresenceDetails,
  type RoomPresence,
} from "@pluma/realtime-sync/browser";
import * as Y from "yjs";
import {
  isWebSocketTicketRefusal,
  requestWebSocketProtocols,
} from "../connection/websocket-ticket";
import type { ClientHttpOptions } from "../rpc/client";
import { bindAudioSender, type PcmAudioStreamSender } from "./pcm";

type Control = typeof EncounterClientControl.Type;
type Message = typeof EncounterServerMessage.Type;
type Payload<T extends Message["type"]> =
  Extract<Message, { type: T }> extends { payload: infer P } ? P : never;

export type EncounterConnectionState =
  "idle" | "connecting" | "connected" | "reconnecting" | "disconnected" | "auth-error" | "disposed";
export type EncounterRealtimeError = Error | Payload<"error">;
type Subscribe<T> = (listener: (value: T) => void) => () => void;
type Timer = ReturnType<typeof setTimeout>;

type SocketPhase =
  | { kind: "awaiting-ready" | "joined" | "syncing"; timeout: Timer }
  | { kind: "connected"; heartbeat: ReturnType<typeof setInterval>; awaitingPong: boolean };

interface SocketSession {
  readonly kind: "socket";
  readonly socket: WebSocket;
  readonly attempt: number;
  phase: SocketPhase;
}

type ClosedStatus = "disconnected" | "auth-error" | "disposed";
type Connection =
  | { kind: "idle" | ClosedStatus }
  | { kind: "opening"; attempt: number; abort: AbortController }
  | { kind: "retry"; timer: Timer }
  | SocketSession;

interface CaptureGrant {
  readonly token: string;
  expiresAt: number;
  authorizeBy: number;
  timer?: Timer;
}

export interface EncounterRealtimeOptions {
  readonly baseUrl: string;
  readonly encounterId: string;
  readonly captureToken?: string;
  readonly deviceKind?: "desktop" | "mobile";
  readonly clientRole?: EncounterClientRole;
  readonly reconnectBaseMs?: number;
  readonly createWebSocket?: (url: URL, protocols: string[]) => WebSocket;
  readonly http?: ClientHttpOptions;
}
export interface EncounterRealtimeClient {
  readonly doc: Y.Doc;
  readonly audio: PcmAudioStreamSender;
  connect(this: void): void;
  disconnect(this: void): void;
  dispose(this: void): void;
  getConnectionState(this: void): EncounterConnectionState;
  revalidateCaptureAccess(this: void): void;
  updatePresence(this: void, state: Partial<PresenceDetails>): void;
  sendMicCommand(this: void, action: EncounterMicCommandAction, targetClientId?: number): void;
  onConnectionStateChange: Subscribe<EncounterConnectionState>;
  onPresence: Subscribe<RoomPresence>;
  onMicCommand: Subscribe<EncounterMicCommandPayload>;
  onTranscript: Subscribe<Payload<"transcript">>;
  onProposal: Subscribe<Payload<"proposal">>;
  onProposalGeneration: Subscribe<Payload<"proposal.generation">>;
  onError: Subscribe<EncounterRealtimeError>;
}

const decodeMessage = Schema.decodeUnknownSync(EncounterServerMessage);
const encodeControl = Schema.encodeSync(EncounterClientControl);
const remoteOrigin = Symbol("encounter WebSocket");
const sendBinaryLimit = 256 * 1024;
const handshakeTimeoutMs = 15_000;
const heartbeatMs = 10_000;
const captureAuthorizationTimeoutMs = 30_000;

function eventChannel<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    subscribe(this: void, listener: (value: T) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(value: T) {
      for (const listener of listeners) listener(value);
    },
    clear: () => listeners.clear(),
  };
}

function encodeCursor(bytes: Uint8Array) {
  if (bytes.byteLength > 384) throw new Error("Posição do cursor muito longa.");
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

function decodeCursor(bytes: string) {
  return Uint8Array.from(atob(bytes.replace(/-/gu, "+").replace(/_/gu, "/")), (char) =>
    char.charCodeAt(0),
  );
}

function parseMessage(data: string) {
  try {
    const json: unknown = JSON.parse(data);
    return decodeMessage(json);
  } catch {
    throw new Error("Mensagem WebSocket inválida.");
  }
}

function connectionState(connection: Connection): EncounterConnectionState {
  switch (connection.kind) {
    case "socket":
      if (connection.phase.kind === "connected") return "connected";
      return connection.attempt === 0 ? "connecting" : "reconnecting";
    case "opening":
      return connection.attempt === 0 ? "connecting" : "reconnecting";
    case "retry":
      return "reconnecting";
    default:
      return connection.kind;
  }
}

function releaseConnection(connection: Connection) {
  switch (connection.kind) {
    case "opening":
      connection.abort.abort();
      break;
    case "retry":
      clearTimeout(connection.timer);
      break;
    case "socket": {
      const { socket, phase } = connection;
      if (phase.kind === "connected") clearInterval(phase.heartbeat);
      else clearTimeout(phase.timeout);
      socket.close();
      break;
    }
  }
}

export function createEncounterRealtimeClient(
  options: EncounterRealtimeOptions,
): EncounterRealtimeClient {
  const url = new URL("/ws/encounters/" + encodeURIComponent(options.encounterId), options.baseUrl);
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol !== "ws:" && url.protocol !== "wss:")
    throw new Error("Endereço WebSocket inválido.");
  if (options.captureToken !== undefined && !/^[\w-]{43}$/u.test(options.captureToken))
    throw new Error("Token de captura inválido.");
  const capture: CaptureGrant | undefined =
    options.captureToken === undefined
      ? undefined
      : { token: options.captureToken, expiresAt: Infinity, authorizeBy: Infinity };

  const createSocket =
    options.createWebSocket ?? ((address, offered) => new WebSocket(address, offered));
  const baseDelay = Math.max(1, Math.min(30_000, options.reconnectBaseMs ?? 500));
  const doc = new Y.Doc();
  let connection: Connection = { kind: "idle" };
  const states = eventChannel<EncounterConnectionState>();
  const presences = eventChannel<RoomPresence>();
  const micCommands = eventChannel<EncounterMicCommandPayload>();
  const transcripts = eventChannel<Payload<"transcript">>();
  const proposals = eventChannel<Payload<"proposal">>();
  const recentProposals = new Map<string, Payload<"proposal">>();
  const generation = eventChannel<Payload<"proposal.generation">>();
  let latestGeneration: Payload<"proposal.generation"> | undefined;
  const errors = eventChannel<EncounterRealtimeError>();
  let presence: Extract<Control, { type: "presence" }> = {
    version: 1,
    type: "presence",
    status: "active",
    cursor: null,
    isRecordingAudio: false,
    recordingPhase: "idle",
    recordingStartedAt: null,
    audioLevel: null,
  };

  function replaceConnection(next: Connection) {
    const previous = connection;
    connection = next;
    releaseConnection(previous);
    return connectionState(previous);
  }

  function transition(next: Connection) {
    const before = replaceConnection(next);
    const after = connectionState(connection);
    if (before !== after) states.emit(after);
  }

  function send(message: Control | Uint8Array<ArrayBuffer>) {
    if (!hasAccess() || connection.kind !== "socket") return false;
    if (connection.socket.readyState !== WebSocket.OPEN) return false;
    connection.socket.send(
      message instanceof Uint8Array ? message : JSON.stringify(encodeControl(message)),
    );
    return true;
  }

  function sendYjs(tag: number, payload: Uint8Array) {
    if (payload.byteLength + 1 > sendBinaryLimit)
      throw new Error("A atualização da nota excede o limite do servidor.");
    const frame = new Uint8Array(payload.byteLength + 1);
    frame[0] = tag;
    frame.set(payload, 1);
    send(frame);
  }

  function interrupt() {
    if (connection.kind === "socket") connection.socket.close(4000, "Tempo de resposta esgotado.");
  }

  const audio = bindAudioSender({ connect, send, interrupt });

  function clearClinicalData() {
    if (!doc.isDestroyed) doc.destroy();
    presences.clear();
    micCommands.clear();
    transcripts.clear();
    proposals.clear();
    recentProposals.clear();
    generation.clear();
    latestGeneration = undefined;
  }

  function rejectAuthorization() {
    const error = new Error("O servidor encerrou o acesso à consulta.");
    close("auth-error", error);
    errors.emit(error);
  }

  function hasAccess() {
    if (connection.kind === "auth-error" || connection.kind === "disposed") return false;
    if (!capture || Date.now() < Math.min(capture.expiresAt, capture.authorizeBy)) return true;
    rejectAuthorization();
    return false;
  }

  function revalidateCaptureAccess() {
    if (!capture) return;
    clearTimeout(capture.timer);
    if (hasAccess()) {
      const deadline = Math.min(capture.expiresAt, capture.authorizeBy);
      if (Number.isFinite(deadline))
        capture.timer = setTimeout(revalidateCaptureAccess, Math.max(1, deadline - Date.now()));
    }
  }

  function beginCaptureAuthorization() {
    if (!capture || capture.authorizeBy !== Infinity) return;
    capture.authorizeBy = Date.now() + captureAuthorizationTimeoutMs;
    revalidateCaptureAccess();
  }

  function receive(session: SocketSession, data: unknown) {
    if (typeof data === "string") {
      const message = parseMessage(data);
      switch (message.type) {
        case "ready":
          if (session.phase.kind !== "awaiting-ready" || message.captureOnly !== Boolean(capture))
            throw new Error("Modo de acesso WebSocket inválido.");
          if (capture && message.captureOnly) {
            capture.expiresAt = Math.min(capture.expiresAt, Date.parse(message.expiresAt));
            if (!hasAccess()) return;
            revalidateCaptureAccess();
          }
          session.phase.kind = "joined";
          send({
            version: 1,
            type: "join",
            clientId: doc.clientID,
            deviceKind: options.deviceKind ?? "desktop",
            ...(options.clientRole ? { clientRole: options.clientRole } : {}),
          });
          return;
        case "pong":
          if (session.phase.kind === "connected") session.phase.awaitingPong = false;
          return;
        case "presence": {
          const { cursor, ...peer } = message.payload;
          presences.emit({
            ...peer,
            cursor: cursor && {
              anchor: decodeCursor(cursor.anchor),
              head: decodeCursor(cursor.head),
            },
          });
          return;
        }
        case "mic.command":
          micCommands.emit(message.payload);
          return;
        case "transcript":
          transcripts.emit(message.payload);
          return;
        case "proposal": {
          const { kind, proposal } = message.payload;
          const key =
            kind === "scribe"
              ? kind
              : kind === "score"
                ? `score:${proposal.calculatorId}`
                : `rx:${proposal.protocolId}`;
          if (recentProposals.get(key)?.proposal.proposalId === proposal.proposalId) return;
          const oldest = recentProposals.keys().next();
          if (recentProposals.size >= 64 && !oldest.done) recentProposals.delete(oldest.value);
          recentProposals.set(key, message.payload);
          proposals.emit(message.payload);
          return;
        }
        case "proposal.generation":
          latestGeneration = message.payload;
          generation.emit(message.payload);
          return;
        case "error":
          audio.receive(message);
          errors.emit(message.payload);
          return;
        case "audio.ack":
        case "audio.stopped":
          audio.receive(message);
          return;
      }
    }

    if (
      session.phase.kind === "awaiting-ready" ||
      !(data instanceof ArrayBuffer) ||
      data.byteLength < 2
    )
      throw new Error("Quadro WebSocket inválido.");
    const [tag] = new Uint8Array(data, 0, 1);
    const payload = new Uint8Array(data, 1);
    switch (tag) {
      case tags.syncStep1:
        sendYjs(tags.syncStep2, yjsDiffFrame(options.encounterId, doc, payload).payload);
        if (session.phase.kind === "joined") {
          // The server immediately follows syncStep1 with syncStep2 on join;
          // echoing syncStep1 back would transfer and apply the whole doc twice.
          session.phase.kind = "syncing";
        }
        return;
      case tags.syncStep2:
      case tags.yjsUpdate:
        if (tag === tags.syncStep2 && session.phase.kind === "joined")
          throw new Error("Quadro colaborativo fora de ordem.");
        Y.applyUpdate(doc, payload, remoteOrigin);
        if (tag === tags.syncStep2 && session.phase.kind === "syncing") {
          send(presence);
          finishHandshake(session);
        }
        return;
      default:
        throw new Error("Quadro colaborativo inválido.");
    }
  }

  function finishHandshake(session: SocketSession) {
    if (connection !== session || session.phase.kind === "connected" || !hasAccess()) return;
    if (capture) capture.authorizeBy = Infinity;
    audio.online();
    if (connection !== session || !hasAccess()) return;
    clearTimeout(session.phase.timeout);
    const phase: Extract<SocketPhase, { kind: "connected" }> = {
      kind: "connected",
      awaitingPong: false,
      heartbeat: setInterval(() => {
        if (connection !== session) return;
        if (!phase.awaitingPong) {
          phase.awaitingPong = true;
          send({ version: 1, type: "ping" });
          return;
        }
        interrupt();
      }, heartbeatMs),
    };
    session.phase = phase;
    states.emit("connected");
    revalidateCaptureAccess();
  }

  function close(kind: ClosedStatus, reason: Error) {
    const previous = replaceConnection({ kind });
    clearTimeout(capture?.timer);
    audio.reset(reason);
    if (kind === "disconnected") {
      if (capture) capture.authorizeBy = Infinity;
    } else {
      clearClinicalData();
    }
    if (previous !== kind && connection.kind === kind) states.emit(kind);
  }

  function retry(attempt: number) {
    beginCaptureAuthorization();
    if (!hasAccess()) return;
    const delay = Math.min(baseDelay * 2 ** (attempt - 1), 30_000);
    const waiting = {
      kind: "retry",
      timer: setTimeout(() => {
        if (connection === waiting) void open(attempt);
      }, delay),
    } satisfies Connection;
    transition(waiting);
  }

  async function open(attempt: number) {
    if (!hasAccess()) return;
    const opening: Connection = { kind: "opening", attempt, abort: new AbortController() };
    transition(opening);
    if (connection !== opening) return;
    const { signal } = opening.abort;
    let current: WebSocket;
    try {
      const protocols = capture
        ? ["pluma-capture." + capture.token]
        : await requestWebSocketProtocols(
            url,
            { purpose: "encounter", encounterId: options.encounterId },
            signal,
            options.http,
          );
      if (connection !== opening || !hasAccess()) return;
      current = createSocket(new URL(url), protocols);
    } catch (error) {
      if (connection !== opening) return;
      if (isWebSocketTicketRefusal(error)) {
        rejectAuthorization();
        return;
      }
      retry(attempt + 1);
      errors.emit(new Error("Não foi possível abrir a conexão."));
      return;
    }
    if (connection !== opening) {
      current.close();
      return;
    }
    current.binaryType = "arraybuffer";
    const session: SocketSession = {
      kind: "socket",
      socket: current,
      attempt,
      phase: {
        kind: "awaiting-ready",
        timeout: setTimeout(
          () => current.close(4000, "Tempo de resposta esgotado."),
          handshakeTimeoutMs,
        ),
      },
    };
    transition(session);
    current.addEventListener("message", (event) => {
      if (connection !== session || current.readyState !== WebSocket.OPEN || !hasAccess()) return;
      const data: unknown = event.data;
      try {
        receive(session, data);
      } catch (error) {
        errors.emit(error instanceof Error ? error : new Error("Mensagem WebSocket inválida."));
      }
    });
    current.addEventListener("error", () => {
      if (connection === session) errors.emit(new Error("Falha na conexão WebSocket."));
    });
    current.addEventListener("close", ({ code }) => {
      if (connection !== session) return;
      if (code === 1008) {
        rejectAuthorization();
        return;
      }
      audio.offline();
      retry(session.phase.kind === "connected" ? 1 : session.attempt + 1);
    });
  }

  const getConnectionState = () => connectionState(connection);

  function connect() {
    if (connection.kind === "disposed") throw new Error("A conexão foi descartada.");
    if (!hasAccess())
      throw new Error(
        capture ? "A sessão de captura foi encerrada." : "O acesso à consulta foi encerrado.",
      );
    if (connection.kind !== "idle" && connection.kind !== "disconnected") return;
    beginCaptureAuthorization();
    void open(0);
  }

  function disconnect() {
    if (!hasAccess()) return;
    close("disconnected", new Error("A conexão da consulta foi encerrada."));
    revalidateCaptureAccess();
  }

  doc.on("update", (update, origin: unknown) => {
    if (origin === remoteOrigin || connection.kind !== "socket") return;
    if (connection.phase.kind !== "syncing" && connection.phase.kind !== "connected") return;
    try {
      sendYjs(tags.yjsUpdate, update);
    } catch (error) {
      if (error instanceof Error) errors.emit(error);
    }
  });

  return {
    doc,
    audio: audio.sender,
    connect,
    disconnect,
    dispose() {
      if (connection.kind === "disposed") return;
      errors.clear();
      close("disposed", new Error("A conexão da consulta foi descartada."));
      states.clear();
    },
    getConnectionState,
    revalidateCaptureAccess,
    updatePresence(partial) {
      if (connection.kind === "disposed") throw new Error("Presença colaborativa indisponível.");
      const { cursor, ...details } = partial;
      presence = {
        ...presence,
        ...details,
        ...(cursor === undefined
          ? {}
          : {
              cursor: cursor && {
                anchor: encodeCursor(cursor.anchor),
                head: encodeCursor(cursor.head),
              },
            }),
      };
      if (getConnectionState() === "connected") send(presence);
    },
    sendMicCommand(action, targetClientId) {
      if (connection.kind === "disposed" || getConnectionState() !== "connected") return;
      send({
        version: 1,
        type: "mic.command",
        action,
        ...(targetClientId !== undefined ? { targetClientId } : {}),
      });
    },
    onConnectionStateChange: states.subscribe,
    onPresence: presences.subscribe,
    onMicCommand: micCommands.subscribe,
    onTranscript: transcripts.subscribe,
    onProposal(handler) {
      const unsubscribe = proposals.subscribe(handler);
      for (const proposal of recentProposals.values()) handler(proposal);
      return unsubscribe;
    },
    onProposalGeneration(handler) {
      const unsubscribe = generation.subscribe(handler);
      if (latestGeneration) handler(latestGeneration);
      return unsubscribe;
    },
    onError: errors.subscribe,
  };
}

export function createPcmAudioStreamSender(
  options: EncounterRealtimeOptions,
): PcmAudioStreamSender & { dispose(this: void): void } {
  const client = createEncounterRealtimeClient(options);
  return { ...client.audio, dispose: client.dispose };
}
