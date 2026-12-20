import { describe, expect, test } from "bun:test";
import {
  MAX_ZOOM_LEVEL,
  MIN_ZOOM_LEVEL,
  nextZoomLevel,
  resolveDesktopShortcut,
  type ShortcutInput,
} from "../src/window-policy";

function key(overrides: Partial<ShortcutInput>): ShortcutInput {
  return {
    type: "keyDown",
    key: "",
    code: "",
    control: false,
    meta: false,
    alt: false,
    shift: false,
    isAutoRepeat: false,
    ...overrides,
  };
}

describe("window policy shortcuts", () => {
  test("maps zoom shortcuts across standard and numpad keys and clamps bounds", () => {
    expect(resolveDesktopShortcut(key({ control: true, key: "=", code: "Equal" }), true)).toBe(
      "zoomIn",
    );
    expect(
      resolveDesktopShortcut(key({ control: true, shift: true, key: "+", code: "Equal" }), true),
    ).toBe("zoomIn");
    expect(resolveDesktopShortcut(key({ control: true, key: "+", code: "NumpadAdd" }), true)).toBe(
      "zoomIn",
    );
    expect(resolveDesktopShortcut(key({ control: true, key: "-", code: "Minus" }), true)).toBe(
      "zoomOut",
    );
    expect(
      resolveDesktopShortcut(key({ control: true, key: "-", code: "NumpadSubtract" }), true),
    ).toBe("zoomOut");
    expect(resolveDesktopShortcut(key({ control: true, key: "0", code: "Digit0" }), true)).toBe(
      "resetZoom",
    );
    expect(resolveDesktopShortcut(key({ control: true, key: "0", code: "Numpad0" }), true)).toBe(
      "resetZoom",
    );

    expect(
      resolveDesktopShortcut(key({ control: true, shift: true, key: "_", code: "Minus" }), true),
    ).toBe("zoomOut");
    expect(
      resolveDesktopShortcut(key({ control: true, shift: true, key: ")", code: "Digit0" }), true),
    ).toBe("resetZoom");

    expect(nextZoomLevel(0, "in")).toBe(0.5);
    expect(nextZoomLevel(0.5, "out")).toBe(0);
    expect(nextZoomLevel(MAX_ZOOM_LEVEL, "in")).toBe(MAX_ZOOM_LEVEL);
    expect(nextZoomLevel(MIN_ZOOM_LEVEL, "out")).toBe(MIN_ZOOM_LEVEL);
  });

  test("revokes local execution only on the explicit shortcut", () => {
    const revoke = key({ control: true, shift: true, key: "F8" });
    expect(resolveDesktopShortcut(revoke, true)).toBe("revokeRemoteExecution");
    expect(resolveDesktopShortcut({ ...revoke, shift: false }, true)).toBeNull();
    expect(resolveDesktopShortcut({ ...revoke, isAutoRepeat: true }, true)).toBeNull();
  });

  test("leaves reload unbound and reserves DevTools for development", () => {
    for (const reload of [
      key({ control: true, key: "r", code: "KeyR" }),
      key({ control: true, shift: true, key: "R", code: "KeyR" }),
      key({ key: "F5", code: "F5" }),
      key({ control: true, alt: true, key: "=", code: "Equal" }),
      key({ type: "keyUp", control: true, key: "=", code: "Equal" }),
    ]) {
      expect(resolveDesktopShortcut(reload, false)).toBeNull();
      expect(resolveDesktopShortcut(reload, true)).toBeNull();
    }

    expect(resolveDesktopShortcut(key({ key: "F11", code: "F11" }), true)).toBe("toggleFullScreen");
    expect(resolveDesktopShortcut(key({ control: true, key: "q", code: "KeyQ" }), true)).toBe(
      "quit",
    );
    expect(resolveDesktopShortcut(key({ control: true, shift: true, key: "I" }), true)).toBeNull();
    expect(resolveDesktopShortcut(key({ key: "F12", code: "F12" }), true)).toBeNull();
    expect(resolveDesktopShortcut(key({ control: true, shift: true, key: "I" }), false)).toBe(
      "toggleDevTools",
    );
    expect(resolveDesktopShortcut(key({ key: "F12", code: "F12" }), false)).toBe("toggleDevTools");
  });
});
