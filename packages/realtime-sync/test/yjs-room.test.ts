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

function makeTaggedParagraph(receiptId: string, text: string) {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.setAttribute("scribeDecisionId", receiptId);
  paragraph.setAttribute("scribeClaimId", "claim-1");
  const run = new Y.XmlText();
  run.insert(0, text);
  paragraph.insert(0, [run]);
  return { paragraph, run };
}

test("receipt tracking taints rewritten, mutated, retagged, or hydrated paragraphs without affecting unrelated edits", async () => {
  const clinician1 = {
    doc: new Y.Doc(),
    events: [] as YjsRoomEvent[],
    peer: {
      clientId: 0,
      clinicianId: ClinicianId.make("clinician-1"),
      deviceKind: "desktop" as const,
      send: () => {},
    },
  };
  clinician1.peer.clientId = clinician1.doc.clientID;
  const clinician2 = {
    doc: new Y.Doc(),
    events: [] as YjsRoomEvent[],
    peer: {
      clientId: 0,
      clinicianId: ClinicianId.make("clinician-2"),
      deviceKind: "mobile" as const,
      send: () => {},
    },
  };
  clinician2.peer.clientId = clinician2.doc.clientID;
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* YjsRoomManager;
        const c1 = yield* manager.joinRoom(room, clinician1.peer);
        const c2 = yield* manager.joinRoom(room, clinician2.peer);
        const receiptIntact = crypto.randomUUID();
        const receiptRetyped = crypto.randomUUID();
        const receiptMutated = crypto.randomUUID();
        const receiptRetagged = crypto.randomUUID();

        // Insert intact + retyped + mutated receipts and an untagged manual paragraph from clinician 1.
        const c1Fragment = clinician1.doc.getXmlFragment(richNoteField);
        const baseline = Y.encodeStateVector(clinician1.doc);
        const pIntact = makeTaggedParagraph(receiptIntact, "Tosse seca.");
        const pRetyped = makeTaggedParagraph(receiptRetyped, "Dispneia aos esforços.");
        const pMutated = makeTaggedParagraph(receiptMutated, "Sem febre.");
        const manual = new Y.XmlElement("paragraph");
        const manualText = new Y.XmlText();
        manualText.insert(0, "Nota manual.");
        manual.insert(0, [manualText]);
        c1Fragment.push([pIntact.paragraph, pRetyped.paragraph, pMutated.paragraph, manual]);
        yield* c1.applyUpdate(Y.encodeStateAsUpdate(clinician1.doc, baseline));
        Y.applyUpdate(clinician2.doc, Y.encodeStateAsUpdate(clinician1.doc));

        expect(manager.isReceiptIntact(room.encounterId, receiptIntact, "clinician-1")).toBe(true);
        expect(manager.isReceiptIntact(room.encounterId, receiptIntact, "clinician-2")).toBe(false);
        expect(manager.isReceiptIntact(room.encounterId, receiptRetyped, "clinician-1")).toBe(true);
        expect(manager.isReceiptIntact(room.encounterId, receiptMutated, "clinician-1")).toBe(true);

        // Clinician 2 edits an unrelated paragraph -> clinician 1 receipts remain intact.
        const c2BeforeUnrelated = Y.encodeStateVector(clinician2.doc);
        const c2Fragment = clinician2.doc.getXmlFragment(richNoteField);
        const unrelated = new Y.XmlElement("paragraph");
        const unrelatedText = new Y.XmlText();
        unrelatedText.insert(0, "Observação paralela.");
        unrelated.insert(0, [unrelatedText]);
        c2Fragment.push([unrelated]);
        yield* c2.applyUpdate(Y.encodeStateAsUpdate(clinician2.doc, c2BeforeUnrelated));
        expect(manager.isReceiptIntact(room.encounterId, receiptIntact, "clinician-1")).toBe(true);

        // Clinician 2 deletes and retypes the exact same phrase with identical receipt attributes.
        const c2BeforeRewrite = Y.encodeStateVector(clinician2.doc);
        c2Fragment.delete(1, 1);
        c2Fragment.insert(1, [
          makeTaggedParagraph(receiptRetyped, "Dispneia aos esforços.").paragraph,
        ]);
        yield* c2.applyUpdate(Y.encodeStateAsUpdate(clinician2.doc, c2BeforeRewrite));
        expect(manager.isReceiptIntact(room.encounterId, receiptRetyped, "clinician-1")).toBe(
          false,
        );
        expect(manager.isReceiptIntact(room.encounterId, receiptIntact, "clinician-1")).toBe(true);

        // Clinician 2 mutates tracked XmlText and restores identical bytes -> still tainted.
        const c2BeforeMutate = Y.encodeStateVector(clinician2.doc);
        const targetParagraph = c2Fragment.get(2);
        if (!(targetParagraph instanceof Y.XmlElement)) throw new Error("Expected paragraph");
        const targetText = targetParagraph.get(0);
        if (!(targetText instanceof Y.XmlText)) throw new Error("Expected XmlText");
        targetText.delete(0, targetText.length);
        targetText.insert(0, "Sem febre.");
        yield* c2.applyUpdate(Y.encodeStateAsUpdate(clinician2.doc, c2BeforeMutate));
        expect(manager.isReceiptIntact(room.encounterId, receiptMutated, "clinician-1")).toBe(
          false,
        );

        // Attaching scribeDecisionId onto an already-existing paragraph taints that receipt.
        const c1BeforeRetag = Y.encodeStateVector(clinician1.doc);
        manual.setAttribute("scribeDecisionId", receiptRetagged);
        manual.setAttribute("scribeClaimId", "claim-retagged");
        yield* c1.applyUpdate(Y.encodeStateAsUpdate(clinician1.doc, c1BeforeRetag));
        expect(manager.isReceiptIntact(room.encounterId, receiptRetagged, "clinician-1")).toBe(
          false,
        );

        // Hydrated receipts from pre-existing snapshots are never attributed.
        const snapshot = yield* manager.exportSnapshot(room.encounterId);
        const hydratedRoom = {
          roomId: "hydrated",
          encounterId: EncounterId.make("hydrated-encounter"),
          patientId: PatientId.make("patient"),
        };
        yield* manager.hydrateRoomFromSnapshot(hydratedRoom.encounterId, snapshot.update);
        expect(
          manager.isReceiptIntact(hydratedRoom.encounterId, receiptIntact, "clinician-1"),
        ).toBe(false);
      }).pipe(Effect.provide(YjsRoomManagerLive)),
    );
  } finally {
    clinician1.doc.destroy();
    clinician2.doc.destroy();
  }
});
