import { upgradeWebSocket } from "@hono/bun";
import type { Hono } from "hono";
import type { WSContext } from "hono/ws";
import { AiPipelineError } from "@medsuite/ai-pipeline";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import type { AudioStreamId } from "@medsuite/contracts/primitives/ids";
import {
  EncounterClientControl,
  EncounterServerMessage,
  encounterBinaryKind,
} from "@medsuite/contracts/realtime/protocol";
import { DateTimeString, UuidString } from "@medsuite/contracts/schema";
import type { PresenceDetails, YjsRoomConnection } from "@medsuite/realtime-sync";
import { EncounterAudioService } from "@medsuite/server-runtime/encounter-audio";
import { EncounterCollaboration } from "@medsuite/server-runtime/encounter-collaboration";
import { EncounterEvents } from "@medsuite/server-runtime/encounter-events";
import { EncounterFocusService } from "@medsuite/server-runtime/encounter-focus";
import { WebSocketTickets, type NativeRuntime } from "@medsuite/server-runtime/native-runtime";
import { WebSocketConnectionsService } from "@medsuite/server-runtime/websocket-connections";
import { AppError } from "@medsuite/shared/errors";
import { newId } from "@medsuite/shared/ids";
import { Cause, Effect, Exit, Fiber, Schema, Stream } from "effect";
import {
  errorServerMessage,
  micCommandMessage,
  parsePcmFrame,
  presenceMessage,
  yjsMessage,
} from "./native-encounter-websocket-helpers";

const kind = encounterBinaryKind;
const decodeControl = Schema.decodeUnknownSync(EncounterClientControl, {
  onExcessProperty: "error",
});
const encodeMessage = Schema.encodeSync(EncounterServerMessage);
const captureProtocol = /^medsuite-capture\.([\w-]{43})$/u;
const binaryLimit = 256 * 1024;

export function registerNativeEncounterWebSocket(
  app: Hono,
  input: {
    readonly runtime: NativeRuntime;
    readonly origins: ReadonlySet<string>;
    readonly hasSession: (sessionId: string, userId: string) => Promise<boolean>;
  },
) {
  const run = async <A, E>(
    program: Effect.Effect<
      A,
      E,
      | EncounterAudioService
      | EncounterCollaboration
      | EncounterFocusService
      | WebSocketConnectionsService
      | WebSocketTickets
    >,
    signal?: AbortSignal,
  ) => {
    const result = await input.runtime.runPromiseExit(program, { signal });
    if (Exit.isFailure(result)) throw Cause.squash(result.cause);
    return result.value;
  };

  const audio = <A, E>(
    use: (service: typeof EncounterAudioService.Service) => Effect.Effect<A, E>,
    signal?: AbortSignal,
  ) => run(Effect.flatMap(EncounterAudioService, use), signal);

  app.get(
    "/ws/encounters/:encounterId",
    upgradeWebSocket(async (c) => {
      if (!input.origins.has(c.req.header("origin") ?? ""))
        throw new AppError("Origem não autorizada.", 403);
      const id = Schema.decodeUnknownSync(UuidString)(c.req.param("encounterId"));
      const headers = new Headers(c.req.raw.headers);
      const token = captureProtocol.exec(headers.get("sec-websocket-protocol") ?? "")?.[1];
      const getIdentity = async (upgrade = false) => {
        if (token) {
          const capture = await run(
            Effect.flatMap(EncounterCollaboration, (service) => service.captureIdentity(token, id)),
          );
          if (!(await input.hasSession(capture.sessionId, capture.actor.id)))
            throw new AppError("Sessão encerrada.", 401);
          return capture;
        }
        const session = await run(
          Effect.flatMap(WebSocketTickets, (tickets) =>
            upgrade
              ? tickets.consume(headers, { purpose: "encounter", encounterId: id })
              : tickets.current(headers),
          ),
        );
        const scope = await run(
          Effect.flatMap(EncounterCollaboration, (service) =>
            service.check(session.user, id, false),
          ),
        );
        if (scope.vaultId !== session.vaultAccessId) throw new AppError("Sessão encerrada.", 401);
        return {
          actor: session.user,
          sessionId: session.sessionId,
          scope,
          expiresAt: session.expiresAt,
        };
      };
      const initial = await getIdentity(true);
      headers.delete("sec-websocket-protocol");
      const { actor, scope } = initial;
      const audioAccess = {
        actor,
        scope,
        sessionId: initial.sessionId,
        ...(token && { captureExpiresAt: initial.expiresAt }),
      };
      const canWrite = roleHasPermission(actor.role, "clinical:write");
      let expiresAt = initial.expiresAt;
      const connectionId = newId();
      let open = true;
      const abortStart = new AbortController();
      const starts = new Map<
        AudioStreamId,
        { cancel: AbortController; done: Promise<{ lastAckedSequence: number }> }
      >();
      let room: YjsRoomConnection | undefined;
      let joined = false;
      let registeredFocus = false;
      let joinedAsMicrophone = false;
      let lastRecordingKey = "false:idle";
      let lastPresence: PresenceDetails = {
        status: "active",
        cursor: null,
        isRecordingAudio: false,
      };
      let inbound = Promise.resolve();
      let received = 0;
      let subscription: Fiber.Fiber<void, unknown> | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      let verifying: Promise<void> | undefined;
      const verify = async () => {
        const identity = await getIdentity();
        if (
          !open ||
          identity.sessionId !== initial.sessionId ||
          identity.scope.vaultId !== scope.vaultId ||
          identity.scope.patientId !== scope.patientId ||
          identity.actor.id !== actor.id ||
          identity.actor.role !== actor.role
        )
          throw new AppError("Sessão encerrada.", 401);
        expiresAt = identity.expiresAt;
      };
      const current = () =>
        (verifying ??= verify().finally(() => {
          verifying = undefined;
        }));
      const close = (socket: WSContext, code: number, reason: string) => {
        if (!open) return;
        open = false;
        abortStart.abort();
        socket.close(code, reason);
      };
      const hasAccess = (socket: WSContext) => {
        if (open && expiresAt <= Date.now()) close(socket, 1008, "Sessão encerrada.");
        return open;
      };
      const send = (
        socket: WSContext,
        message: typeof EncounterServerMessage.Type | Uint8Array<ArrayBuffer>,
      ) => {
        if (!hasAccess(socket)) return;
        // Bun bounds queued outbound bytes and closes slow peers.
        try {
          socket.send(
            message instanceof Uint8Array ? message : JSON.stringify(encodeMessage(message)),
          );
        } catch {
          close(socket, 1011, "Conexão indisponível.");
        }
      };
      const respondToError = (socket: WSContext, error: unknown) => {
        const message = errorServerMessage(error);
        if (message === "unauthorized") {
          close(socket, 1008, "Sessão encerrada.");
          return;
        }
        send(socket, message);
      };
      return {
        onOpen: (_event, socket) => {
          inbound = run(
            Effect.flatMap(WebSocketConnectionsService, (service) =>
              service.register({
                connectionId,
                sessionId: initial.sessionId,
                userId: initial.actor.id,
                connectedAt: new Date(),
                send: () => Effect.void,
                close: (code, reason) =>
                  Effect.sync(() => close(socket, code ?? 1008, reason ?? "Sessão encerrada.")),
              }),
            ),
          )
            .then(async () => {
              if (!open)
                return run(
                  Effect.flatMap(WebSocketConnectionsService, (service) =>
                    service.unregister(connectionId),
                  ),
                );
              await current();
              if (!hasAccess(socket)) return undefined;
              subscription = input.runtime.runFork(
                Effect.gen(function* () {
                  const bus = yield* EncounterEvents;
                  yield* Stream.runForEach(Stream.fromPubSub(bus), ({ vaultId, message }) =>
                    Effect.sync(() => {
                      if (token && message.type !== "transcript") return;
                      const payload =
                        message.type === "transcript" ? message.payload : message.payload.proposal;
                      if (
                        joined &&
                        vaultId === initial.scope.vaultId &&
                        payload.encounterId === id &&
                        payload.patientId === initial.scope.patientId
                      )
                        send(socket, message);
                    }),
                  );
                }),
              );
              send(
                socket,
                token
                  ? {
                      version: 1,
                      type: "ready",
                      captureOnly: true,
                      expiresAt: DateTimeString.make(new Date(expiresAt).toISOString()),
                    }
                  : { version: 1, type: "ready", captureOnly: false },
              );
              timer = setInterval(() => {
                void current().catch(() => close(socket, 1008, "Sessão encerrada."));
              }, 5000);
              timer.unref();
              return undefined;
            })
            .catch(() => close(socket, 1008, "Sessão encerrada."));
        },
        onMessage: (event, socket) => {
          if (!hasAccess(socket)) return;
          if (received >= 32) {
            close(socket, 1008, "Limite de mensagens.");
            return;
          }
          received++;
          const data = event.data;
          let pendingAudio = false;
          inbound = inbound
            .then(async () => {
              if (!hasAccess(socket)) return;
              if (typeof data === "string") {
                await current();
                if (!hasAccess(socket)) return;
                if (Buffer.byteLength(data) > 256 * 1024)
                  throw new AppError("Mensagem muito grande.", 413);
                const message = decodeControl(JSON.parse(data));
                if (
                  Buffer.byteLength(data) > 4096 &&
                  message.type !== "audio.device-frame" &&
                  message.type !== "audio.stop"
                )
                  throw new AppError("Mensagem muito grande.", 413);
                switch (message.type) {
                  case "ping":
                    if (room) await run(room.updatePresence(lastPresence));
                    return send(socket, { version: 1, type: "pong" });
                  case "join": {
                    if (joined) throw new AppError("Acesso colaborativo indisponível.", 403);
                    const clientRole = message.clientRole ?? (token ? "microphone" : "workspace");
                    room = await run(
                      Effect.flatMap(EncounterCollaboration, (service) =>
                        service.joinRoom(actor, scope, {
                          clientId: message.clientId,
                          deviceKind: message.deviceKind,
                          clientRole,
                          send: (eventLocal) => {
                            if (!open) throw new Error("Conexão encerrada.");
                            send(
                              socket,
                              eventLocal.type === "yjs"
                                ? yjsMessage(eventLocal.frame)
                                : eventLocal.type === "mic.command"
                                  ? micCommandMessage(eventLocal.command)
                                  : presenceMessage(eventLocal.presence),
                            );
                          },
                        }),
                      ),
                    );
                    if (!open) {
                      await run(room.disconnect());
                      return;
                    }
                    joined = true;
                    joinedAsMicrophone = clientRole === "microphone";
                    if (!token && canWrite && clientRole === "workspace") {
                      registeredFocus = true;
                      await run(
                        Effect.flatMap(EncounterFocusService, (service) =>
                          service.registerWorkspaceConnection(actor, scope, {
                            clientId: `room:${message.clientId}`,
                            deviceKind: message.deviceKind,
                            connectionId,
                          }),
                        ),
                      );
                    } else if (canWrite && joinedAsMicrophone) {
                      await run(
                        Effect.flatMap(EncounterFocusService, (service) =>
                          service.notifyAudioStateChanged(
                            scope.vaultId,
                            actor.id,
                            scope.encounterId,
                            scope.patientId,
                          ),
                        ),
                      );
                    }
                    send(socket, yjsMessage(room.stateVector));
                    send(socket, yjsMessage(room.diff));
                    for (const peer of room.peers) send(socket, presenceMessage(peer));
                    return;
                  }
                  case "presence": {
                    if (!room || !canWrite)
                      throw new AppError("Acesso colaborativo indisponível.", 403);
                    const nextRecordingKey = `${String(message.isRecordingAudio)}:${message.recordingPhase ?? "idle"}`;
                    const recordingChanged = nextRecordingKey !== lastRecordingKey;
                    lastRecordingKey = nextRecordingKey;
                    lastPresence = {
                      status: message.status,
                      cursor: message.cursor && {
                        anchor: Buffer.from(message.cursor.anchor, "base64url"),
                        head: Buffer.from(message.cursor.head, "base64url"),
                      },
                      isRecordingAudio: message.isRecordingAudio,
                      ...(message.recordingPhase !== undefined
                        ? { recordingPhase: message.recordingPhase }
                        : {}),
                      ...(message.recordingStartedAt !== undefined
                        ? { recordingStartedAt: message.recordingStartedAt }
                        : {}),
                      ...(message.audioLevel !== undefined
                        ? { audioLevel: message.audioLevel }
                        : {}),
                    };
                    await run(room.updatePresence(lastPresence));
                    if (recordingChanged) {
                      await run(
                        Effect.flatMap(EncounterFocusService, (service) =>
                          service.notifyAudioStateChanged(
                            scope.vaultId,
                            actor.id,
                            scope.encounterId,
                            scope.patientId,
                          ),
                        ),
                      );
                    }
                    return;
                  }
                  case "mic.command":
                    if (!room || !canWrite)
                      throw new AppError("Acesso colaborativo indisponível.", 403);
                    return run(
                      room.sendMicCommand({
                        action: message.action,
                        ...(message.targetClientId !== undefined
                          ? { targetClientId: message.targetClientId }
                          : {}),
                      }),
                    );
                  case "audio.device-abort": {
                    if (!canWrite || token) throw new AppError("Permissão insuficiente.", 403);
                    const pending = starts.get(message.streamId);
                    pending?.cancel.abort();
                    const abort = () =>
                      audio((service) => service.abortDevice(audioAccess, message.streamId));
                    await (pending ? pending.done.then(abort, () => undefined) : abort());
                    return send(socket, {
                      version: 1,
                      type: "audio.stopped",
                      payload: {
                        streamId: message.streamId,
                        warning: "Captura de dispositivo interrompida.",
                      },
                    });
                  }
                  case "audio.device-frame": {
                    if (!canWrite || token) throw new AppError("Permissão insuficiente.", 403);
                    const pcm = Buffer.from(message.pcm, "base64");
                    if (pcm.toString("base64") !== message.pcm)
                      throw new AppError("Áudio inválido.", 400);
                    try {
                      const ack = await audio((service) =>
                        service.append(
                          audioAccess,
                          { streamId: message.streamId, sequence: message.sequence, pcm },
                          message.turns,
                        ),
                      );
                      return send(socket, {
                        version: 1,
                        type: "audio.ack",
                        payload: { streamId: message.streamId, ...ack },
                      });
                    } finally {
                      pcm.fill(0);
                    }
                  }
                  case "audio.start":
                  case "audio.resume":
                  case "audio.stop": {
                    if (!canWrite) throw new AppError("Permissão insuficiente.", 403);
                    if (message.type === "audio.stop") {
                      pendingAudio = true;
                      const pending = starts.get(message.streamId);
                      pending?.cancel.abort();
                      const stop = () =>
                        audio((service) =>
                          service.stop(audioAccess, message.streamId, message.deviceTurns),
                        );
                      void (
                        pending
                          ? pending.done.then(stop, () => ({ streamId: message.streamId }))
                          : stop()
                      )
                        .then((payload) =>
                          send(socket, { version: 1, type: "audio.stopped", payload }),
                        )
                        .catch((error: unknown) =>
                          respondToError(
                            socket,
                            error instanceof AiPipelineError
                              ? new AppError(
                                  "A transcrição local falhou. Confira a instalação em Configurações → Recursos locais.",
                                  503,
                                )
                              : error,
                          ),
                        )
                        .finally(() => {
                          received--;
                        });
                      return;
                    }
                    if (message.type === "audio.start") {
                      if (starts.has(message.streamId))
                        throw new AppError("A captura já está iniciando.", 409);
                      const cancel = new AbortController();
                      const signal = AbortSignal.any([abortStart.signal, cancel.signal]);
                      const done = audio(
                        (service) => service.start(audioAccess, message.streamId, message.config),
                        signal,
                      );
                      pendingAudio = true;
                      starts.set(message.streamId, { cancel, done });
                      void done
                        .then((ack) => {
                          if (!signal.aborted)
                            send(socket, {
                              version: 1,
                              type: "audio.ack",
                              payload: { streamId: message.streamId, ...ack },
                            });
                          return undefined;
                        })
                        .catch((error: unknown) => {
                          if (!signal.aborted)
                            respondToError(
                              socket,
                              error instanceof AiPipelineError
                                ? new AppError(
                                    "O motor de transcrição não iniciou. Confira Configurações → Recursos locais.",
                                    503,
                                  )
                                : error,
                            );
                        })
                        .finally(() => {
                          starts.delete(message.streamId);
                          received--;
                        });
                      return;
                    }
                    const ack = await audio((service) =>
                      service.resume(audioAccess, message.streamId, message.fromSequence),
                    );
                    return send(socket, {
                      version: 1,
                      type: "audio.ack",
                      payload: { streamId: message.streamId, ...ack },
                    });
                  }
                }
              }
              const binary =
                data instanceof ArrayBuffer
                  ? new Uint8Array(data)
                  : data instanceof Uint8Array
                    ? data
                    : null;
              if (!binary || binary.length < 2 || binary.length > binaryLimit)
                throw new AppError("Quadro inválido.");
              const tag = binary[0];
              if (tag === kind.pcm) {
                if (!canWrite || binary.byteLength < 42)
                  throw new AppError("Quadro de áudio inválido.");
                const frame = parsePcmFrame(binary);
                const ack = await audio((service) => service.append(audioAccess, frame));
                return send(socket, {
                  version: 1,
                  type: "audio.ack",
                  payload: { streamId: frame.streamId, ...ack },
                });
              }
              if (!room) throw new AppError("Acesso colaborativo indisponível.", 403);
              if (tag === kind.syncStep1)
                return send(socket, yjsMessage(await run(room.diffSince(binary.subarray(1)))));
              if ((tag === kind.syncStep2 || tag === kind.yjsUpdate) && canWrite)
                return run(room.applyUpdate(binary.subarray(1)));
              throw new AppError("Quadro colaborativo inválido.");
            })
            .catch((error: unknown) => respondToError(socket, error))
            .finally(() => {
              if (!pendingAudio) received--;
            });
        },
        onClose: () => {
          open = false;
          abortStart.abort();
          headers.delete("cookie");
          headers.delete("sec-websocket-protocol");
          if (timer) clearInterval(timer);
          if (subscription) input.runtime.runFork(Fiber.interrupt(subscription));
          void run(
            Effect.gen(function* () {
              if (room) yield* room.disconnect();
              if (registeredFocus) {
                yield* (yield* EncounterFocusService).releaseConnection(
                  scope.vaultId,
                  actor.id,
                  connectionId,
                );
              }
              if (canWrite && (joinedAsMicrophone || lastRecordingKey !== "false:idle")) {
                yield* (yield* EncounterFocusService).notifyAudioStateChanged(
                  scope.vaultId,
                  actor.id,
                  scope.encounterId,
                  scope.patientId,
                );
              }
              yield* (yield* WebSocketConnectionsService).unregister(connectionId);
            }),
          ).catch(() => undefined);
        },
        onError: (_event, socket) => close(socket, 1011, "Conexão indisponível."),
      };
    }),
  );
}
