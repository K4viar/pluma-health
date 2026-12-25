import { describe, expect, test } from "bun:test";
import {
  discardDecision,
  hasOpenModal,
  shouldOpenQuickDialog,
  snapshotIsDirty,
} from "../src/components/modal-discard";

describe("discardDecision", () => {
  test("clean editor closes immediately", () => {
    expect(discardDecision({ dirty: false })).toBe("close");
  });

  test("dirty editor asks before discarding", () => {
    expect(discardDecision({ dirty: true })).toBe("confirm-discard");
  });

  test("busy editor blocks closing even when dirty", () => {
    expect(discardDecision({ dirty: true, busy: true })).toBe("blocked");
    expect(discardDecision({ dirty: false, busy: true })).toBe("blocked");
  });
});

describe("snapshotIsDirty", () => {
  test("unchanged form state is clean, including OCR text restored verbatim", () => {
    const initial = { title: "Protocolo", contentText: "texto do OCR", scope: "organization" };
    expect(snapshotIsDirty(initial, { ...initial })).toBe(false);
  });

  test("any field change is dirty", () => {
    expect(snapshotIsDirty({ title: "" }, { title: "Novo" })).toBe(true);
    expect(snapshotIsDirty({ contentText: "" }, { contentText: "texto do OCR" })).toBe(true);
    expect(snapshotIsDirty(["a"], ["a", "b"])).toBe(true);
  });
});

describe("hasOpenModal", () => {
  test("detects an open native dialog or aria-modal dialog", () => {
    const open = { querySelector: () => ({}) } as unknown as ParentNode;
    const closed = { querySelector: () => null } as unknown as ParentNode;
    expect(hasOpenModal(open)).toBe(true);
    expect(hasOpenModal(closed)).toBe(false);
  });
});

describe("shouldOpenQuickDialog", () => {
  const ctrlK = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: "k" };

  test("Ctrl+K opens when no modal is open", () => {
    expect(shouldOpenQuickDialog(ctrlK, false)).toBe(true);
    expect(
      shouldOpenQuickDialog({ ...ctrlK, ctrlKey: false, metaKey: true, key: "K" }, false),
    ).toBe(true);
  });

  test("Ctrl+K never stacks over an open modal", () => {
    expect(shouldOpenQuickDialog(ctrlK, true)).toBe(false);
  });

  test("modified or unrelated keys do not open", () => {
    expect(shouldOpenQuickDialog({ ...ctrlK, shiftKey: true }, false)).toBe(false);
    expect(shouldOpenQuickDialog({ ...ctrlK, altKey: true }, false)).toBe(false);
    expect(shouldOpenQuickDialog({ ...ctrlK, key: "s" }, false)).toBe(false);
    expect(shouldOpenQuickDialog({ ...ctrlK, ctrlKey: false }, false)).toBe(false);
  });
});
