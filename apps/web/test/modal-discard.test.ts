import { expect, test } from "bun:test";
import {
  discardDecision,
  shouldOpenQuickDialog,
  snapshotIsDirty,
} from "../src/components/modal-discard";

test("closing a clinical editor respects a pending save and a changed OCR draft", () => {
  const initial = { title: "Protocolo", contentText: "texto do OCR" };
  const restored = snapshotIsDirty(initial, { ...initial });
  const edited = snapshotIsDirty(initial, { ...initial, contentText: "texto corrigido" });
  expect(discardDecision({ dirty: restored })).toBe("close");
  expect(discardDecision({ dirty: edited })).toBe("confirm-discard");
  expect(discardDecision({ dirty: edited, busy: true })).toBe("blocked");
});

test("quick search leaves the active modal in control", () => {
  const ctrlK = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: "k" };
  expect(shouldOpenQuickDialog(ctrlK, false)).toBe(true);
  expect(shouldOpenQuickDialog(ctrlK, true)).toBe(false);
  expect(shouldOpenQuickDialog({ ...ctrlK, shiftKey: true }, false)).toBe(false);
});
