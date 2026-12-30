import { upgradeWebSocket } from "@hono/bun";
import type { Context, Hono } from "hono";
import type { WSContext } from "hono/ws";
import { AiPipelineError } from "@pluma/ai-pipeline";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  EncounterClientControl,
  EncounterServerMessage,
  encounterBinaryKind,
  pcmFlightWindow,
} from "@pluma/contracts/realtime/protocol";
import { DateTimeString, UuidString } from "@pluma/contracts/schema";
import type { PresenceDetails, YjsRoomConnection } from "@pluma/realtime-sync";
import { EncounterAudioService } from "@pluma/server-runtime/encounter-audio";
import { EncounterAiService } from "@pluma/server-runtime/encounter-ai";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { EncounterEvents } from "@pluma/server-runtime/encounter-events";
import { EncounterFocusService } from "@pluma/server-runtime/encounter-focus";
import { WebSocketTickets, type NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { WebSocketConnectionsService } from "@pluma/server-runtime/websocket-connections";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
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
const captureProtocol = /^pluma-capture\.([\w-]{43})$/u;
const binaryLimit = 256 * 1024;
const messageLimit = 32;
let nextAudioConnectionEpoch = 0;

export function registerNativeEncounterWebSocket(
  app: Hono,
  input: {
    readonly runtime: NativeRuntime;
    readonly origins: ReadonlySet<string>;
    readonly isLoopback: (c: Context) => boolean;
    readonly hasSession: (sessionId: string, userId: string) => Promise<boolean>;
  },
) {
  const run = async <A, E>(
    program: Effect.Effect<
      A,
      E,
      | EncounterAudioService
      | EncounterAiService
      | EncounterCollaboration
      | EncounterFocusService
      | WebSocketConnectionsService
      | WebSocketTickets
    >,
  ) => {
    const result = await input.runtime.runPromiseExit(program);
    if (Exit.isFailure(result)) throw Cause.squash(result.cause);
    return result.value;
  };

  const audio = <A, E>(
    use: (service: typeof EncounterAudioService.Service) => Effect.Effect<A, E>,
  ) => run(Effect.flatMap(EncounterAudioService, use));

  app.get(
    "/ws/encounters/:encounterId",
    upgradeWebSocket(async (c) => {
      if (!input.origins.has(c.req.header("origin") ?? ""))
        throw new AppError("Origem não autorizada.", 403);
      const isLoopback = input.isLoopback(c);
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
      const connectionEpoch = ++nextAudioConnectionEpoch;
      const initial = await getIdentity(true);
      headers.delete("sec-websocket-protocol");
      const { actor, scope } = initial;
      const audioAccess = {
        connectionEpoch,
        actor,
        scope,
        sessionId: initial.sessionId,
        ...(token && { captureExpiresAt: initial.expiresAt }),
      };
      const canWrite = roleHasPermission(actor.role, "clinical:write");
      let expiresAt = initial.expiresAt;
      const connectionId = newId();
      let open = true;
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
      // Only the serial queue should pause reads. Detached audio jobs may need a stop or abort.
      let queued = 0;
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
                isLoopback,
                purpose: "encounter",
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
                  yield* Stream.runForEach(
                    Stream.fromPubSub(bus),
                    ({ vaultId, actorId, grant, message }) =>
                      Effect.gen(function* () {
                        if (token && message.type !== "transcript") return;
                        if (actorId && (actorId !== actor.id || !canWrite || joinedAsMicrophone))
                          return;
                        const payload =
                          message.type === "proposal" ? message.payload.proposal : message.payload;
                        if (
                          joined &&
                          vaultId === initial.scope.vaultId &&
                          payload.encounterId === id &&
                          payload.patientId === initial.scope.patientId
                        ) {
                          const permitted = yield* (yield* EncounterCollaboration).canDeliverAi(
                            actor,
                            initial.sessionId,
                            scope,
                            grant,
                          );
                          if (permitted) send(socket, message);
                        }
                      }).pipe(Effect.ignore),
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
        onMessage: (event, socket: WSContext<Bun.ServerWebSocket<unknown>>) => {
          if (!hasAccess(socket)) return;
          if (received >= messageLimit) {
            close(socket, 1008, "Limite de mensagens.");
            return;
          }
          received++;
          // Leave room for messages Bun has already read from the socket.
          queued++;
          if (queued === messageLimit / 4) socket.raw?.pause();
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
                    if (!token && canWrite && clientRole === "workspace") {
                      const runState = await run(
                        Effect.flatMap(EncounterAiService, (service) =>
                          service.proposalGeneration(actor, scope),
                        ),
                      );
                      if (runState) {
                        for (const payload of runState.proposals)
                          send(socket, { version: 1, type: "proposal", payload });
                        send(socket, {
                          version: 1,
                          type: "proposal.generation",
                          payload: runState.generation,
                        });
                      }
                    }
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
                    if (message.action === "start")
                      await run(
                        Effect.flatMap(EncounterCollaboration, (service) =>
                          service.check(actor, id, true, true),
                        ),
                      );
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
                    await audio((service) => service.abortDevice(audioAccess, message.streamId));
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
                      void audio((service) =>
                        service.stop(
                          audioAccess,
                          message.streamId,
                          message.deviceTurns,
                          message.deviceIncomplete,
                        ),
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
                    const ack = await audio((service) =>
                      message.type === "audio.start"
                        ? service.start(audioAccess, message.streamId, message.config)
                        : service.resume(audioAccess, message.streamId, message.fromSequence),
                    );
                    return send(socket, {
                      version: 1,
                      type: "audio.ack",
                      payload: {
                        streamId: message.streamId,
                        ...ack,
                        maxInFlightFrames: pcmFlightWindow,
                      },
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
              queued--;
              if (queued === 0 && open && socket.raw?.isPaused) socket.raw.resume();
            });
        },
        onClose: () => {
          open = false;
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
