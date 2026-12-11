import { propertyBudget } from "../../../quality/property";
import { ClinicianId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import * as fc from "fast-check";
import * as Y from "yjs";
import { YjsRoomManager, YjsRoomManagerLive, type YjsRoomConnection } from "../src";
import { plainNoteField } from "../src/browser";

const budget = propertyBudget(18);
type Message = { connection: YjsRoomConnection; bytes: Uint8Array };
type Session = {
  peers: { doc: Y.Doc; connection: YjsRoomConnection }[];
  outgoing: Message[];
};
function append(session: Session, peer: number, char: string) {
  const { doc, connection } = session.peers[peer]!;
  const vector = Y.encodeStateVector(doc);
  const text = doc.getText(plainNoteField);
  text.insert(text.length, char);
  session.outgoing.push({ connection, bytes: Y.encodeStateAsUpdate(doc, vector) });
}
function deliver({ connection, bytes }: Message) {
  return Effect.runPromise(connection.applyUpdate(bytes));
}
const edit = fc
  .tuple(fc.integer({ min: 0, max: 1 }), fc.constantFrom("a", "b", "ç", "é"))
  .map(([peer, char]): fc.AsyncCommand<string[], Session> => ({
    check: () => true,
    toString: () => `edit(${peer},${char})`,
    async run(model, session) {
      append(session, peer, char);
      model.push(char);
    },
  }));
const send = fc.nat(100).map((index): fc.AsyncCommand<string[], Session> => ({
  check: () => true,
  toString: () => `deliver(${index})`,
  async run(_, session) {
    await deliver(session.outgoing[index % session.outgoing.length]!);
  },
}));

test("out-of-order and duplicate Yjs frames preserve all edits on both peers and in the room snapshot", async () => {
  await fc.assert(
    fc.asyncProperty(fc.commands([edit, send], { maxCommands: 20 }), async (commands) => {
      const docs = [new Y.Doc(), new Y.Doc()];
      try {
        await Effect.runPromise(
          Effect.gen(function* () {
            const manager = yield* YjsRoomManager;
            const room = {
              roomId: "draft",
              encounterId: EncounterId.make("synthetic-encounter"),
              patientId: PatientId.make("synthetic-patient"),
            };
            const connections = yield* Effect.all(
              docs.map((doc, i) =>
                manager.joinRoom(room, {
                  clientId: doc.clientID,
                  clinicianId: ClinicianId.make("synthetic-" + i),
                  deviceKind: i ? "mobile" : "desktop",
                  send(event) {
                    if (event.type === "yjs") Y.applyUpdate(doc, event.frame.payload);
                  },
                }),
              ),
            );
            const session: Session = {
              peers: docs.map((doc, i) => ({ doc, connection: connections[i]! })),
              outgoing: [],
            };
            const model = ["X", "Y", "Z"];
            append(session, 0, "X");
            append(session, 0, "Y");
            append(session, 1, "Z");
            yield* Effect.promise(() =>
              fc.asyncModelRun(() => ({ model, real: session }), commands),
            );
            for (const message of session.outgoing.toReversed())
              yield* message.connection.applyUpdate(message.bytes);
            const snapshot = yield* manager.exportSnapshot(room.encounterId);
            expect(Array.from(snapshot.note.plainText).toSorted()).toEqual(model.toSorted());
            for (const doc of docs) {
              expect(doc.getText(plainNoteField).toString()).toBe(snapshot.note.plainText);
              expect(Y.decodeStateVector(Y.encodeStateVector(doc))).toEqual(
                Y.decodeStateVector(snapshot.stateVector),
              );
            }
          }).pipe(Effect.provide(YjsRoomManagerLive)),
        );
      } finally {
        for (const doc of docs) doc.destroy();
      }
    }),
    budget,
  );
});
