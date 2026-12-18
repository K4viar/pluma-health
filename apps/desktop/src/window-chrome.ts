import {
  nativeImage,
  nativeTheme,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
  type NativeImage,
} from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";

export type ChromeTone = "light" | "dark";

export interface ChromePalette {
  readonly background: string;
  readonly symbol: string;
  readonly overlayColor: string;
}

const palettes: Readonly<Record<ChromeTone, ChromePalette>> = {
  light: {
    background: "#f6f3ea",
    symbol: "#17302a",
    overlayColor: "#00000000",
  },
  dark: {
    background: "#0f1a15",
    symbol: "#f0efe7",
    overlayColor: "#00000000",
  },
};

export const MAIN_TITLEBAR_OVERLAY_HEIGHT = 43;
export const CLEANUP_TITLEBAR_OVERLAY_HEIGHT = 36;

export function chromePalette(tone: ChromeTone): ChromePalette {
  return palettes[tone];
}

function resolveChromeTone(
  themeColor: string | null | undefined,
  fallbackDark: boolean,
): ChromeTone {
  if (typeof themeColor === "string") {
    const match = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/iu.exec(themeColor.trim());
    const hex = match?.[1];
    if (hex) {
      const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
      const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
      const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      return luminance < 0.35 ? "dark" : "light";
    }
  }
  return fallbackDark ? "dark" : "light";
}

export function resolveWindowIcon(assetDirectory: string): NativeImage | undefined {
  if (process.platform !== "win32") return undefined;
  const iconPath = join(assetDirectory, "pluma.ico");
  if (!existsSync(iconPath)) return undefined;
  const image = nativeImage.createFromPath(iconPath);
  return image.isEmpty() ? undefined : image;
}

export function customTitleBarOptions(
  tone: ChromeTone,
  overlayHeight = MAIN_TITLEBAR_OVERLAY_HEIGHT,
): Pick<
  BrowserWindowConstructorOptions,
  "titleBarStyle" | "titleBarOverlay" | "trafficLightPosition" | "autoHideMenuBar"
> {
  const palette = chromePalette(tone);
  if (process.platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 14, y: 14 },
    };
  }
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: palette.overlayColor,
      symbolColor: palette.symbol,
      height: overlayHeight,
    },
    autoHideMenuBar: true,
  };
}

export function attachWindowThemeSync(
  window: BrowserWindow,
  options?: { readonly overlayHeight?: number },
): void {
  let rendererTone: ChromeTone | null = null;
  let lastApplied: ChromeTone | null = null;

  const apply = (tone: ChromeTone) => {
    if (window.isDestroyed() || lastApplied === tone) return;
    lastApplied = tone;
    const palette = chromePalette(tone);
    window.setBackgroundColor(palette.background);
    if (options?.overlayHeight !== undefined && process.platform !== "darwin") {
      try {
        window.setTitleBarOverlay({
          color: palette.overlayColor,
          symbolColor: palette.symbol,
          height: options.overlayHeight,
        });
      } catch {
        // Ignore on environments where the window does not expose a title bar overlay.
      }
    }
  };

  window.webContents.on("did-change-theme-color", (_event, color) => {
    rendererTone = resolveChromeTone(color, nativeTheme.shouldUseDarkColors);
    apply(rendererTone);
  });

  const onNativeThemeUpdated = () => {
    if (rendererTone === null) {
      apply(nativeTheme.shouldUseDarkColors ? "dark" : "light");
    }
  };
  nativeTheme.on("updated", onNativeThemeUpdated);
  window.once("closed", () => nativeTheme.off("updated", onNativeThemeUpdated));
}
