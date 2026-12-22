import { ClinicianId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import * as Y from "yjs";
import { plainNoteField, richNoteField } from "../src/browser";
import { YjsRoomManager, YjsRoomManagerLive, type YjsRoomEvent } from "../src";

const room = {
  roomId: "draft",
  encounterId: EncounterId.make("encounter"),
  patientId: PatientId.make("patient"),
};

function client(deviceKind: "desktop" | "mobile") {
  const doc = new Y.Doc();
  const events: YjsRoomEvent[] = [];
  return {
    doc,
    events,
    peer: {
      clientId: doc.clientID,
      clinicianId: ClinicianId.make(deviceKind),
      deviceKind,
      send: (event: YjsRoomEvent) => {
        events.push(event);
        if (event.type === "yjs") Y.applyUpdate(doc, event.frame.payload);
      },
    },
  };
}

test("desktop and mobile converge on concurrent edits and reload the exact snapshot", async () => {
  const desktop = client("desktop");
  const mobile = client("mobile");
  const restored = new Y.Doc();
  try {
    const snapshot = await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* YjsRoomManager;
        const desktopConnection = yield* manager.joinRoom(room, desktop.peer);
        expect(desktopConnection.stateVector.kind).toBe("sync_step_1");
        expect(desktopConnection.diff.kind).toBe("sync_step_2");
        const text = desktop.doc.getText(plainNoteField);
        text.insert(0, "acdf");
        const paragraph = new Y.XmlElement("paragraph");
        const richText = new Y.XmlText();
        paragraph.insert(0, [richText, new Y.XmlElement("hardBreak")]);
        richText.insert(0, "Linha", { bold: {} });
        const end = new Y.XmlText();
        paragraph.insert(2, [end]);
        end.insert(0, "instrução retirada", { strike: {} });
        desktop.doc.getXmlFragment(richNoteField).insert(0, [paragraph]);
        yield* desktopConnection.applyUpdate(
          Y.encodeStateAsUpdate(desktop.doc, desktopConnection.stateVector.payload),
        );

        const mobileConnection = yield* manager.joinRoom(room, mobile.peer);
        Y.applyUpdate(mobile.doc, mobileConnection.diff.payload);
        expect(mobile.doc.getText(plainNoteField).toString()).toBe("acdf");
        expect(mobileConnection.peers.map((peer) => peer.deviceKind)).toEqual([
          "desktop",
          "mobile",
        ]);
        const { payload: baseline } = mobileConnection.stateVector;

        text.insert(1, "b");
        mobile.doc.getText(plainNoteField).insert(3, "e");
        const desktopUpdate = Y.encodeStateAsUpdate(desktop.doc, baseline);
        const mobileUpdate = Y.encodeStateAsUpdate(mobile.doc, baseline);
        yield* desktopConnection.applyUpdate(desktopUpdate);
        yield* mobileConnection.applyUpdate(mobileUpdate);

        for (const device of [desktop, mobile]) {
          expect(device.doc.getText(plainNoteField).toString()).toBe("abcdef");
          const updates = device.events.filter((event) => event.type === "yjs");
          expect(updates).toHaveLength(1);
          expect(updates[0]?.frame.kind).toBe("update");
        }

        const position = (index: number) =>
          Y.encodeRelativePosition(
            Y.createRelativePositionFromTypeIndex(mobile.doc.getText(plainNoteField), index),
          );
        const cursor = { anchor: position(1), head: position(4) };
        yield* mobileConnection.updatePresence({
          status: "active",
          cursor,
          isRecordingAudio: true,
        });
        expect(desktop.events.at(-1)).toMatchObject({
          type: "presence",
          presence: {
            clientId: mobile.doc.clientID,
            deviceKind: "mobile",
            isRecordingAudio: true,
            cursor,
          },
        });
        yield* mobileConnection.disconnect();
        expect(desktop.events.at(-1)).toMatchObject({
          type: "presence",
          presence: {
            clientId: mobile.doc.clientID,
            status: "disconnected",
            cursor: null,
            isRecordingAudio: false,
          },
        });
        expect(yield* Effect.result(mobileConnection.applyUpdate(mobileUpdate))).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ValidationError" },
        });
        expect(manager.readDraftText(room.encounterId)).toBe(
          "abcdef\nLinha\n[Tachado: instrução retirada]",
        );
        return yield* manager.exportSnapshot(room.encounterId);
      }).pipe(Effect.provide(YjsRoomManagerLive)),
    );

    expect(snapshot.note.text).toBe("abcdef\nLinha\n[Tachado: instrução retirada]");
    expect(snapshot.note.structuredXml).toBe(
      "<paragraph><bold>Linha</bold><hardbreak></hardbreak><strike>instrução retirada</strike></paragraph>",
    );
    expect(new Date(snapshot.exportedAt).toISOString()).toBe(snapshot.exportedAt);
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* YjsRoomManager;
        yield* manager.hydrateRoomFromSnapshot(room.encounterId, snapshot.update);
        const connection = yield* manager.joinRoom(room, {
          ...mobile.peer,
          clientId: restored.clientID,
        });
        Y.applyUpdate(restored, connection.diff.payload);
        expect(restored.getText(plainNoteField).toString()).toBe("abcdef");
        expect(Y.encodeStateVector(restored)).toEqual(snapshot.stateVector);
        expect(connection.peers).toHaveLength(1);
        expect((yield* manager.exportSnapshot(room.encounterId)).note).toEqual(snapshot.note);
      }).pipe(Effect.provide(YjsRoomManagerLive)),
    );
  } finally {
    desktop.doc.destroy();
    mobile.doc.destroy();
    restored.destroy();
  }
});

test("stale presence is removed and an old connection cannot disconnect the rejoined peer", async () => {
  const desktop = client("desktop");
  const mobile = client("mobile");
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* YjsRoomManager;
        const desktopConnection = yield* manager.joinRoom(room, desktop.peer);
        const stale = yield* manager.joinRoom(room, mobile.peer);
        yield* TestClock.adjust("45 seconds");
        yield* desktopConnection.updatePresence({
          status: "active",
          cursor: null,
          isRecordingAudio: false,
        });
        yield* TestClock.adjust("15 seconds");
        expect(desktop.events.at(-1)).toMatchObject({
          type: "presence",
          presence: { clientId: mobile.doc.clientID, status: "disconnected" },
        });
        const renewed = yield* manager.joinRoom(room, mobile.peer);
        yield* stale.disconnect();
        yield* renewed.updatePresence({ status: "idle", cursor: null, isRecordingAudio: false });
        expect(desktop.events.at(-1)).toMatchObject({
          type: "presence",
          presence: { clientId: mobile.doc.clientID, status: "idle" },
        });
      }).pipe(Effect.provide(YjsRoomManagerLive.pipe(Layer.provideMerge(TestClock.layer())))),
    );
  } finally {
    desktop.doc.destroy();
    mobile.doc.destroy();
  }
});

test("markCommitted evicts empty committed rooms and retains post-snapshot edits", async () => {
  const desktop = client("desktop");
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* YjsRoomManager;
        const conn = yield* manager.joinRoom(room, desktop.peer);
        desktop.doc.getText(plainNoteField).insert(0, "primeira revisão");
        yield* conn.applyUpdate(Y.encodeStateAsUpdate(desktop.doc, conn.stateVector.payload));
        const firstSnapshot = yield* manager.exportSnapshot(room.encounterId);
        // Simulate a concurrent edit arriving after exportSnapshot but before markCommitted.
        desktop.doc.getText(plainNoteField).insert(0, "nova ");
        yield* conn.applyUpdate(Y.encodeStateAsUpdate(desktop.doc, firstSnapshot.stateVector));
        yield* conn.disconnect();
        yield* manager.markCommitted(room.encounterId, firstSnapshot.revision);
        // Uncommitted post-snapshot edit must survive eviction and 60s idle expiry.
        yield* TestClock.adjust("90 seconds");
        expect(manager.readDraftText(room.encounterId)).toBe("nova primeira revisão");
        // Committing the latest snapshot revision on an empty room evicts it immediately.
        const secondSnapshot = yield* manager.exportSnapshot(room.encounterId);
        yield* manager.markCommitted(room.encounterId, secondSnapshot.revision);
        expect(manager.readDraftText(room.encounterId)).toBeUndefined();
      }).pipe(Effect.provide(YjsRoomManagerLive.pipe(Layer.provideMerge(TestClock.layer())))),
    );
  } finally {
    desktop.doc.destroy();
  }
});
