import type { RealtimeEnvelope } from "@pluma/contracts/realtime/protocol";
import type { YjsSyncFrame } from "@pluma/contracts/realtime/yjs-sync";
import * as Y from "yjs";

export type AudioFrame = Extract<RealtimeEnvelope, { type: "audio" }>["payload"];

// These shared type names are part of the draft format. "default" is Tiptap's collaboration field.
export const richNoteField = "default";
export const plainNoteField = "note";

export function yjsStateVectorFrame(roomId: string, doc: Y.Doc): YjsSyncFrame {
  return { roomId, kind: "sync_step_1", payload: Y.encodeStateVector(doc) };
}

export function yjsDiffFrame(roomId: string, doc: Y.Doc, stateVector?: Uint8Array): YjsSyncFrame {
  return { roomId, kind: "sync_step_2", payload: Y.encodeStateAsUpdate(doc, stateVector) };
}
