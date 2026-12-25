/**
 * Whole-row activation (UI guide rule #8): the row is the target, but a
 * secondary control inside it (button, menu, checkbox, link, input, …)
 * keeps its own action and must never trigger the row's navigation.
 * The primary link/button of the row stays the single keyboard target;
 * this guard only extends mouse/touch activation to the rest of the row.
 */
const rowInteractiveSelector =
  "a, button, input, select, textarea, label, summary, details, form, dialog, [role='menu'], [role='menuitem'], [role='checkbox'], [contenteditable='true'], [data-row-action]";

export type RowClickEvent = {
  defaultPrevented?: boolean;
  button?: number;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  target?: unknown;
  currentTarget?: unknown;
};

function closestInteractive(target: unknown, currentTarget?: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element =
    typeof Node !== "undefined" &&
    typeof Element !== "undefined" &&
    target instanceof Node &&
    !(target instanceof Element)
      ? target.parentElement
      : target;
  if (!element || typeof element !== "object" || !("closest" in element)) return false;
  const closest = element.closest;
  if (typeof closest !== "function") return false;
  const match: unknown = closest.call(element, rowInteractiveSelector);
  if (match == null) return false;
  // Ignore interactive ancestors outside the clickable row itself (e.g. a
  // host <dialog> or outer <form>) so only controls inside the row block it.
  if (typeof Node !== "undefined" && currentTarget instanceof Node && match instanceof Node) {
    return match !== currentTarget && currentTarget.contains(match);
  }
  return true;
}

export function shouldActivateRow(event: RowClickEvent, selectionText = ""): boolean {
  if (event.defaultPrevented) return false;
  if (event.button !== undefined && event.button !== 0) return false;
  // Modified clicks belong to the primary link (new tab/window), not the row.
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  // Finishing a text selection inside the row must not navigate away.
  if (selectionText.trim()) return false;
  return !closestInteractive(event.target, event.currentTarget);
}

export function rowActivationHandler(onActivate: () => void) {
  return (event: RowClickEvent) => {
    const selectionText =
      typeof window !== "undefined" && typeof window.getSelection === "function"
        ? (window.getSelection()?.toString() ?? "")
        : "";
    if (shouldActivateRow(event, selectionText)) onActivate();
  };
}

/** Hover/focus treatment shared by clickable rows; pair with cursor-pointer. */
export const clickableRowClass =
  "cursor-pointer transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle focus-within:bg-clinical-surface-subtle";
