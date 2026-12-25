/**
 * Shared rules for modal discard confirmation and shortcut guards.
 *
 * One modal at a time: a discard confirmation is a state of the modal that
 * holds the unsaved work, never a second dialog stacked on top of it, and a
 * global shortcut never opens another modal over an open one.
 */

export type DiscardDecision = "close" | "confirm-discard" | "blocked";

/**
 * What a close request (Esc, backdrop, Fechar/Cancelar) should do.
 * Busy work (a write in flight) blocks closing; unsaved changes ask first;
 * a clean editor closes immediately.
 */
export function discardDecision({
  dirty,
  busy,
}: {
  dirty: boolean;
  busy?: boolean | undefined;
}): DiscardDecision {
  if (busy) return "blocked";
  return dirty ? "confirm-discard" : "close";
}

/** Stable-enough snapshot comparison for plain form state. */
export function snapshotIsDirty(initial: unknown, current: unknown): boolean {
  return JSON.stringify(initial) !== JSON.stringify(current);
}

type ModalRoot = { querySelector(selectors: string): unknown };

/** True when any modal dialog is already open in the document. */
export function hasOpenModal(root: ModalRoot): boolean {
  return root.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') != null;
}

/**
 * Ctrl/Cmd+K opens a quick dialog only when no modal is already open, so the
 * shortcut never stacks a second modal over the current one.
 */
export function shouldOpenQuickDialog(
  event: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key">,
  modalOpen: boolean,
): boolean {
  return (
    !modalOpen &&
    !event.altKey &&
    !event.shiftKey &&
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "k"
  );
}
