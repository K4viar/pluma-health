import { describe, expect, test } from "bun:test";
import type { MenuItemConstructorOptions } from "electron";
import {
  buildApplicationMenuTemplate,
  buildCleanupMenuTemplate,
  MAX_ZOOM_LEVEL,
  MIN_ZOOM_LEVEL,
  nextZoomLevel,
  resolveDesktopShortcut,
  type ShortcutInput,
} from "../src/window-policy";

const noop = () => undefined;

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

function flattenMenu(items: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  const result: MenuItemConstructorOptions[] = [];
  for (const item of items) {
    result.push(item);
    if (Array.isArray(item.submenu)) result.push(...flattenMenu(item.submenu));
  }
  return result;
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

describe("window policy menus", () => {
  test("omits server info, reload, and packaged DevTools while keeping edit and zoom", () => {
    const packaged = flattenMenu(
      buildApplicationMenuTemplate({
        remote: false,
        canCleanLocalData: true,
        packaged: true,
        onRevokeRemoteExecution: noop,
        onOpenCleanup: noop,
        onQuit: noop,
      }),
    );
    const labels = packaged.map((item) => item.label ?? "");
    const roles = packaged.map((item) => item.role);

    expect(labels.some((label) => /Servidor|Copiar endereço|Recarregar/u.test(label))).toBe(false);
    expect(roles).not.toContain("reload");
    expect(roles).not.toContain("forceReload");
    expect(roles).not.toContain("toggleDevTools");
    expect(roles).toEqual(
      expect.arrayContaining(["copy", "paste", "resetZoom", "zoomIn", "zoomOut"]),
    );
    expect(labels).toContain("Remover dados locais antes de desinstalar…");
    expect(labels).not.toContain("Desativar execução de IA local");

    const unpackagedRemote = flattenMenu(
      buildApplicationMenuTemplate({
        remote: true,
        canCleanLocalData: false,
        packaged: false,
        onRevokeRemoteExecution: noop,
        onOpenCleanup: noop,
        onQuit: noop,
      }),
    );
    expect(unpackagedRemote.map((item) => item.role)).toContain("toggleDevTools");
    expect(unpackagedRemote.map((item) => item.label)).toContain("Desativar execução de IA local");
    expect(
      unpackagedRemote.find((item) => item.label === "Remover dados locais antes de desinstalar…")
        ?.enabled,
    ).toBe(false);
  });

  test("keeps cleanup menu minimal", () => {
    const items = flattenMenu(buildCleanupMenuTemplate());
    expect(items.map((item) => item.role).filter(Boolean)).toEqual(["close"]);
  });
});
