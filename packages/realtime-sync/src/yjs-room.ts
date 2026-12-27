import { richTextToPlainText } from "@pluma/shared/rich-text";
import { ValidationError } from "@pluma/contracts/primitives/errors";
import type { ClinicianId, EncounterId } from "@pluma/contracts/primitives/ids";
import type {
  EncounterMicCommandAction,
  EncounterMicCommandPayload,
} from "@pluma/contracts/realtime/protocol";
import type { YjsRoomMetadata, YjsSyncFrame } from "@pluma/contracts/realtime/yjs-sync";
import type { JsonValue } from "@pluma/contracts/shared";
import { readYjsNote, yjsChildren } from "./yjs-note";
import { Clock, Context, Effect, Layer, Schedule } from "effect";
import * as Y from "yjs";
import type { PresenceDetails, RoomPresence } from "./presence";
import { plainNoteField, richNoteField, yjsDiffFrame, yjsStateVectorFrame } from "./protocol";

export type YjsRoomEvent =
  | { readonly type: "yjs"; readonly frame: YjsSyncFrame }
  | { readonly type: "presence"; readonly presence: RoomPresence }
  | { readonly type: "mic.command"; readonly command: EncounterMicCommandPayload };

export interface YjsRoomPeer extends Pick<
  RoomPresence,
  "clientId" | "clinicianId" | "deviceKind" | "clientRole"
> {
  /** Send synchronously in transport order. Throw if the connection can no longer receive. */
  readonly send: (event: YjsRoomEvent) => void;
}

export interface YjsRoomConnection {
  readonly stateVector: YjsSyncFrame;
  readonly diff: YjsSyncFrame;
  readonly peers: readonly RoomPresence[];
  readonly applyUpdate: (update: Uint8Array) => Effect.Effect<void, ValidationError>;
  readonly diffSince: (stateVector: Uint8Array) => Effect.Effect<YjsSyncFrame, ValidationError>;
  /** Refresh presence on heartbeat, even when cursor and recording state are unchanged. */
  readonly updatePresence: (details: PresenceDetails) => Effect.Effect<void, ValidationError>;
  readonly sendMicCommand: (input: {
    readonly action: EncounterMicCommandAction;
    readonly targetClientId?: number;
  }) => Effect.Effect<void, ValidationError>;
  readonly disconnect: () => Effect.Effect<void>;
}

export interface YjsDraftVersion {
  readonly instanceId: string;
  readonly revision: number;
}
export interface YjsRoomSnapshot extends YjsDraftVersion {
  readonly update: Uint8Array;
  readonly stateVector: Uint8Array;
  readonly note: {
    readonly text: string;
    readonly structuredXml: string;
    readonly contentJson: ReturnType<typeof readYjsNote>;
    readonly plainText: string;
  };
  readonly exportedAt: string;
}

export interface YjsRoomUpdateOrigin {
  readonly clinicianId: ClinicianId;
  readonly clientId: number;
}

export interface YjsRoomService {
  readonly joinRoom: (
    metadata: YjsRoomMetadata,
    peer: YjsRoomPeer,
    stateVector?: Uint8Array,
    initial?:
      | { readonly update: Uint8Array }
      | { readonly content: readonly JsonValue[]; readonly seed?: number },
  ) => Effect.Effect<YjsRoomConnection, ValidationError>;
  readonly readDraftVersion: (encounterId: EncounterId) => YjsDraftVersion | null;
  readonly readDraftNote: (encounterId: EncounterId) => ReturnType<typeof readYjsNote> | undefined;
  readonly readDraftText: (encounterId: EncounterId) => string | undefined;
  readonly readRoomPeers: (encounterId: EncounterId) => readonly RoomPresence[];
  readonly isReceiptIntact: (
    encounterId: EncounterId,
    receiptId: string,
    actorId: string,
  ) => boolean;
  readonly exportSnapshot: (
    encounterId: EncounterId,
  ) => Effect.Effect<YjsRoomSnapshot, ValidationError>;
  /** Mark a previously exported snapshot revision as durably committed; closes the room immediately if empty and unchanged. */
  readonly markCommitted: (encounterId: EncounterId, revision: number) => Effect.Effect<void>;
  /** Merge a trusted saved update into the room without replacing an active draft. */
  readonly hydrateRoomFromSnapshot: (
    encounterId: EncounterId,
    update: Uint8Array,
    existingOnly?: boolean,
  ) => Effect.Effect<void, ValidationError>;
  /** Call after the draft has been persisted or explicitly discarded. */
  readonly clear: Effect.Effect<void>;
  readonly closeRoom: (encounterId: EncounterId) => Effect.Effect<void, ValidationError>;
}

export class YjsRoomManager extends Context.Service<YjsRoomManager, YjsRoomService>()(
  "@pluma/YjsRoomManager",
) {}

interface ConnectedPeer {
  readonly send: YjsRoomPeer["send"];
  presence: RoomPresence;
  seenAt: number;
}

interface TrackedReceipt {
  readonly authorId: ClinicianId | null;
  tainted: boolean;
  readonly paragraphs: ReadonlySet<Y.XmlElement>;
  readonly nodes: ReadonlySet<Y.XmlElement | Y.XmlText>;
}

interface Room {
  readonly doc: Y.Doc;
  readonly peers: Map<number, ConnectedPeer>;
  readonly receipts: Map<string, TrackedReceipt>;
  readonly seenElements: WeakSet<Y.XmlElement>;
  destroyed: boolean;
  metadata?: YjsRoomMetadata;
  revision: number;
  committedRevision: number;
  emptySince: number | null;
}

function isRoomUpdateOrigin(value: unknown): value is YjsRoomUpdateOrigin {
  return (
    typeof value === "object" &&
    value !== null &&
    "clinicianId" in value &&
    typeof value.clinicianId === "string" &&
    "clientId" in value &&
    typeof value.clientId === "number"
  );
}

function collectSubtree(root: Y.XmlElement, out: Set<Y.XmlElement | Y.XmlText>) {
  out.add(root);
  for (const child of root.toArray()) {
    if (child instanceof Y.XmlText) out.add(child);
    else if (child instanceof Y.XmlElement) collectSubtree(child, out);
  }
}

function collectFragmentState(fragment: Y.XmlFragment) {
  const elements: Y.XmlElement[] = [];
  const tagged = new Map<string, Set<Y.XmlElement>>();
  const visit = (parent: Y.XmlFragment) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      elements.push(child);
      if (child.nodeName === "paragraph") {
        const decisionId = child.getAttribute("scribeDecisionId");
        if (typeof decisionId === "string" && decisionId.length > 0) {
          let group = tagged.get(decisionId);
          if (!group) {
            group = new Set();
            tagged.set(decisionId, group);
          }
          group.add(child);
        }
      }
      visit(child);
    }
  };
  visit(fragment);
  return { elements, tagged };
}

function observeReceipts(room: Room, fragment: Y.XmlFragment) {
  room.doc.on("afterTransaction", (tx: Y.Transaction) => {
    if (room.destroyed || (tx.changed.size === 0 && tx.deleteSet.clients.size === 0)) return;
    const origin = isRoomUpdateOrigin(tx.origin) ? tx.origin : null;
    const changedTypes = new Set<unknown>(tx.changed.keys());
    const { elements, tagged } = collectFragmentState(fragment);
    for (const [receiptId, tracked] of room.receipts) {
      if (tracked.tainted) continue;
      for (const node of tracked.nodes) {
        if (changedTypes.has(node)) {
          tracked.tainted = true;
          break;
        }
      }
      if (!tracked.tainted) {
        const current = tagged.get(receiptId);
        if (!current || current.size !== tracked.paragraphs.size) {
          tracked.tainted = true;
        } else {
          for (const paragraph of tracked.paragraphs) {
            if (!current.has(paragraph)) {
              tracked.tainted = true;
              break;
            }
          }
        }
      }
    }
    for (const [receiptId, paragraphs] of tagged) {
      if (room.receipts.has(receiptId)) continue;
      const nodes = new Set<Y.XmlElement | Y.XmlText>();
      let preExisting = false;
      for (const paragraph of paragraphs) {
        if (room.seenElements.has(paragraph)) preExisting = true;
        collectSubtree(paragraph, nodes);
      }
      const attributed = origin !== null && !preExisting;
      room.receipts.set(receiptId, {
        authorId: attributed ? origin.clinicianId : null,
        tainted: !attributed,
        paragraphs,
        nodes,
      });
    }
    for (const element of elements) room.seenElements.add(element);
  });
}

function destroyRoom(room: Room) {
  room.destroyed = true;
  room.peers.clear();
  room.receipts.clear();
  room.doc.destroy();
}

function makeRoom(): Room {
  const doc = new Y.Doc();
  doc.getText(plainNoteField);
  const fragment = doc.getXmlFragment(richNoteField);
  const room: Room = {
    doc,
    peers: new Map(),
    receipts: new Map(),
    seenElements: new WeakSet(),
    destroyed: false,
    revision: 0,
    committedRevision: 0,
    emptySince: null,
  };
  observeReceipts(room, fragment);
  return room;
}

function disconnected(peer: ConnectedPeer, now: number): RoomPresence {
  return {
    ...peer.presence,
    status: "disconnected",
    cursor: null,
    isRecordingAudio: false,
    recordingPhase: "idle",
    recordingStartedAt: null,
    audioLevel: null,
    updatedAt: new Date(now).toISOString(),
  };
}

function sendToTargets(
  room: Room,
  targets: readonly [number, ConnectedPeer][],
  event: YjsRoomEvent,
  now: number,
) {
  const disconnectedEvents: YjsRoomEvent[] = [];
  for (const [clientId, peer] of targets) {
    try {
      peer.send(event);
    } catch {
      room.peers.delete(clientId);
      disconnectedEvents.push({ type: "presence", presence: disconnected(peer, now) });
    }
  }
  for (const dropped of disconnectedEvents) broadcast(room, dropped, now);
}

function broadcast(room: Room, event: YjsRoomEvent, now: number, origin?: ConnectedPeer) {
  const pending = [event];
  for (const next of pending) {
    for (const [clientId, peer] of room.peers) {
      if (peer === origin && next === event) continue;
      try {
        peer.send(next);
      } catch {
        room.peers.delete(clientId);
        pending.push({ type: "presence", presence: disconnected(peer, now) });
      }
    }
  }
}

function applyUpdate(room: Room, update: Uint8Array, now: number, origin?: ConnectedPeer) {
  const txOrigin: YjsRoomUpdateOrigin | undefined = origin
    ? { clinicianId: origin.presence.clinicianId, clientId: origin.presence.clientId }
    : undefined;
  Y.decodeUpdate(update);
  Y.applyUpdate(room.doc, update, txOrigin);
  if (origin) room.revision += 1;
  if (room.metadata) {
    // Forward the received update even when Yjs is waiting for its dependencies.
    const frame: YjsSyncFrame = { roomId: room.metadata.roomId, kind: "update", payload: update };
    broadcast(room, { type: "yjs", frame }, now, origin);
  }
}

const makeYjsRoomManager = Effect.gen(function* () {
  const rooms = new Map<EncounterId, Room>();

  let closing = false;
  const clear = Effect.sync(() => {
    for (const room of rooms.values()) destroyRoom(room);
    rooms.clear();
  });
  yield* Effect.addFinalizer(() =>
    Effect.andThen(
      Effect.sync(() => {
        closing = true;
      }),
      clear,
    ),
  );

  const expireStalePeers = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [encounterId, room] of rooms) {
      for (const [id, peer] of room.peers) {
        if (now - peer.seenAt >= 60_000) {
          room.peers.delete(id);
          broadcast(room, { type: "presence", presence: disconnected(peer, now) }, now);
        }
      }
      if (room.peers.size === 0) {
        room.emptySince ??= now;
        // Evict clean/committed empty rooms after 60 s so Y.Doc instances do not
        // accumulate unboundedly across a clinic workday while preserving
        // uncommitted drafts.
        if (room.committedRevision === room.revision && now - room.emptySince >= 60_000) {
          destroyRoom(room);
          rooms.delete(encounterId);
        }
      } else {
        room.emptySince = null;
      }
    }
  });
  yield* expireStalePeers.pipe(Effect.repeat(Schedule.spaced("15 seconds")), Effect.forkScoped);

  return {
    clear,
    joinRoom: (metadata, peer, stateVector, initial) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Effect.try({
          try: () => {
            if (closing) throw new ValidationError({ message: "Salas Yjs indisponíveis." });
            const { encounterId, patientId, roomId } = metadata;
            const { clientId, clinicianId, deviceKind, clientRole, send } = peer;
            const existing = rooms.get(encounterId);
            const previous = existing?.metadata;
            if (previous && (previous.patientId !== patientId || previous.roomId !== roomId)) {
              throw new ValidationError({ message: "Vínculo da sala inválido." });
            }
            if (existing?.peers.has(clientId)) {
              throw new ValidationError({ message: "Cliente já conectado à sala." });
            }
            const room = existing ?? makeRoom();
            try {
              if (!existing && initial) {
                if ("update" in initial) applyUpdate(room, initial.update, now);
                else {
                  const randomClientId = room.doc.clientID;
                  if (initial.seed !== undefined) room.doc.clientID = initial.seed;
                  try {
                    room.doc.getXmlFragment(richNoteField).insert(0, yjsChildren(initial.content));
                  } finally {
                    room.doc.clientID = randomClientId;
                  }
                }
              }
              const diff = yjsDiffFrame(roomId, room.doc, stateVector);
              const initialState = yjsStateVectorFrame(roomId, room.doc);
              const joined: ConnectedPeer = {
                send,
                seenAt: now,
                presence: {
                  roomId,
                  clinicianId,
                  clientId,
                  deviceKind,
                  ...(clientRole ? { clientRole } : {}),
                  status: "active",
                  cursor: null,
                  isRecordingAudio: false,
                  recordingPhase: "idle",
                  recordingStartedAt: null,
                  audioLevel: null,
                  updatedAt: new Date(now).toISOString(),
                },
              };
              room.metadata = { encounterId, patientId, roomId };
              rooms.set(encounterId, room);
              room.peers.set(clientId, joined);
              broadcast(room, { type: "presence", presence: joined.presence }, now, joined);

              const isConnected = () => room.peers.get(clientId) === joined;
              function connected<A>(use: (time: number) => A, invalidMessage: string) {
                return Effect.flatMap(Clock.currentTimeMillis, (time) =>
                  Effect.try({
                    try: () => {
                      if (!isConnected()) {
                        throw new ValidationError({ message: "Cliente desconectado da sala." });
                      }
                      const result = use(time);
                      joined.seenAt = time;
                      return result;
                    },
                    catch: (error) =>
                      error instanceof ValidationError
                        ? error
                        : new ValidationError({ message: invalidMessage }),
                  }),
                );
              }
              return {
                stateVector: initialState,
                diff,
                peers: Array.from(room.peers.values(), (entry) => entry.presence),
                applyUpdate: (update) =>
                  connected(
                    (time) => applyUpdate(room, update, time, joined),
                    "Atualização Yjs inválida.",
                  ),
                diffSince: (vector) =>
                  connected(
                    () => yjsDiffFrame(roomId, room.doc, vector),
                    "Vetor de estado Yjs inválido.",
                  ),
                updatePresence: (details) =>
                  connected((time) => {
                    const recordingPhase =
                      details.recordingPhase ?? (details.isRecordingAudio ? "recording" : "idle");
                    const recordingStartedAt =
                      details.recordingStartedAt !== undefined
                        ? details.recordingStartedAt
                        : recordingPhase === "recording"
                          ? (joined.presence.recordingStartedAt ?? null)
                          : null;
                    const prev = joined.presence;
                    const audioLevel =
                      recordingPhase === "recording"
                        ? (details.audioLevel ?? prev.audioLevel ?? null)
                        : null;
                    const onlyAudioLevelChanged =
                      prev.status === details.status &&
                      prev.isRecordingAudio === details.isRecordingAudio &&
                      prev.recordingPhase === recordingPhase &&
                      prev.recordingStartedAt === recordingStartedAt &&
                      prev.cursor === null &&
                      details.cursor === null;
                    joined.presence = {
                      ...prev,
                      status: details.status,
                      cursor: details.cursor,
                      isRecordingAudio: details.isRecordingAudio,
                      recordingPhase,
                      recordingStartedAt,
                      audioLevel,
                      updatedAt: new Date(time).toISOString(),
                    };
                    // Avoid echoing 2.2 Hz audio-level meters back to the recording client itself.
                    broadcast(
                      room,
                      { type: "presence", presence: joined.presence },
                      time,
                      onlyAudioLevelChanged ? joined : undefined,
                    );
                  }, "Presença Yjs inválida."),
                sendMicCommand: (input) =>
                  connected((time) => {
                    const targets = [...room.peers.entries()].filter(([id, candidate]) => {
                      const { presence } = candidate;
                      if (candidate === joined || presence.clinicianId !== clinicianId)
                        return false;
                      if (input.targetClientId !== undefined && input.targetClientId !== id)
                        return false;
                      return (
                        presence.clientRole === "microphone" ||
                        (input.action === "stop" &&
                          (presence.isRecordingAudio ||
                            presence.recordingPhase === "starting" ||
                            presence.recordingPhase === "recording"))
                      );
                    });
                    if (!targets.length) return;
                    const command: EncounterMicCommandPayload = {
                      action: input.action,
                      fromClientId: clientId,
                      fromDeviceKind: deviceKind,
                      ...(input.targetClientId !== undefined
                        ? { targetClientId: input.targetClientId }
                        : {}),
                    };
                    sendToTargets(room, targets, { type: "mic.command", command }, time);
                  }, "Comando de microfone inválido."),
                disconnect: () =>
                  Effect.map(Clock.currentTimeMillis, (time) => {
                    if (isConnected()) {
                      room.peers.delete(clientId);
                      if (room.peers.size === 0) room.emptySince = time;
                      broadcast(
                        room,
                        { type: "presence", presence: disconnected(joined, time) },
                        time,
                      );
                    }
                  }),
              } satisfies YjsRoomConnection;
            } catch (error) {
              if (!existing) destroyRoom(room);
              throw error;
            }
          },
          catch: (error) =>
            error instanceof ValidationError
              ? error
              : new ValidationError({ message: "Vetor de estado Yjs inválido." }),
        }),
      ),
    readDraftVersion: (encounterId) => {
      const room = rooms.get(encounterId);
      return room ? { instanceId: room.doc.guid, revision: room.revision } : null;
    },
    readDraftNote: (encounterId) => {
      const room = rooms.get(encounterId);
      return room ? readYjsNote(room.doc) : undefined;
    },
    readDraftText: (encounterId) => {
      const room = rooms.get(encounterId);
      return room ? richTextToPlainText(readYjsNote(room.doc)) : undefined;
    },
    readRoomPeers: (encounterId) => {
      const room = rooms.get(encounterId);
      return room ? Array.from(room.peers.values(), (peer) => peer.presence) : [];
    },
    isReceiptIntact: (encounterId, receiptId, actorId) => {
      const room = rooms.get(encounterId);
      const entry = room?.receipts.get(receiptId);
      return Boolean(entry && !entry.tainted && entry.authorId === actorId);
    },
    exportSnapshot: (encounterId) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const room = rooms.get(encounterId);
        if (!room) return yield* new ValidationError({ message: "Sala inexistente." });
        const fragment = room.doc.getXmlFragment(richNoteField);
        const contentJson = readYjsNote(room.doc);
        return {
          instanceId: room.doc.guid,
          revision: room.revision,
          update: Y.encodeStateAsUpdate(room.doc),
          stateVector: Y.encodeStateVector(room.doc),
          note: {
            text: richTextToPlainText(contentJson),
            structuredXml: fragment.toJSON(),
            contentJson,
            plainText: room.doc.getText(plainNoteField).toString(),
          },
          exportedAt: new Date(now).toISOString(),
        };
      }),
    markCommitted: (encounterId, revision) =>
      Effect.sync(() => {
        const room = rooms.get(encounterId);
        if (!room) return;
        room.committedRevision = Math.max(
          room.committedRevision,
          Math.min(revision, room.revision),
        );
        if (room.peers.size === 0 && room.committedRevision === room.revision) {
          destroyRoom(room);
          rooms.delete(encounterId);
        }
      }),
    hydrateRoomFromSnapshot: (encounterId, update, existingOnly) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (closing) return yield* new ValidationError({ message: "Salas Yjs indisponíveis." });
        const existing = rooms.get(encounterId);
        if (existingOnly && !existing) return undefined;
        const room = existing ?? makeRoom();
        return yield* Effect.try({
          try: () => {
            applyUpdate(room, update, now);
            rooms.set(encounterId, room);
          },
          catch: () => {
            if (!existing) destroyRoom(room);
            return new ValidationError({ message: "Estado salvo Yjs inválido." });
          },
        });
      }),
    closeRoom: (encounterId) =>
      Effect.gen(function* () {
        const room = rooms.get(encounterId);
        if (!room) return;
        if (room.peers.size > 0) {
          yield* new ValidationError({ message: "A sala tem clientes conectados." });
        }
        destroyRoom(room);
        rooms.delete(encounterId);
      }),
  } satisfies YjsRoomService;
});

export function mergeYjsSnapshots(updates: Uint8Array[]): Uint8Array {
  for (const update of updates) Y.decodeUpdate(update);
  return new Uint8Array(Y.mergeUpdates(updates));
}

export const YjsRoomManagerLive = Layer.effect(YjsRoomManager, makeYjsRoomManager);
