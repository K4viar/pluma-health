import { describe, expect, test } from "bun:test";
import { isQuickSearchShortcut } from "./discoveryNavigation";

const ctrlK = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: "k" };

describe("isQuickSearchShortcut", () => {
  test("Ctrl+K opens quick search when nothing else is open", () => {
    expect(isQuickSearchShortcut(ctrlK, false)).toBe(true);
    expect(isQuickSearchShortcut(ctrlK, false, false)).toBe(true);
  });

  test("Ctrl+K never stacks over an open modal such as NIHSS patient mode", () => {
    expect(isQuickSearchShortcut(ctrlK, false, true)).toBe(false);
  });

  test("editable fields keep the shortcut", () => {
    expect(isQuickSearchShortcut(ctrlK, true, false)).toBe(false);
  });
});
