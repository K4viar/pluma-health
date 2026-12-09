import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useColorScheme } from "react-native";
import { layout, palette, printColors, radius, spacing, themes } from "@medsuite/design-tokens";
import { platform } from "./hub";

export type ThemePreference = "system" | "light" | "dark";

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function mixHex(first: string, second: string, ratio: number): string {
  const a = parseHex(first);
  const b = parseHex(second);
  const channels = [0, 1, 2].map((index) =>
    Math.round((a[index] ?? 0) * ratio + (b[index] ?? 0) * (1 - ratio))
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${channels.join("")}`;
}

function alphaHex(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function buildColors(scheme: "light" | "dark") {
  const base = themes[scheme].colors;
  const dark = scheme === "dark";
  return {
    bg: base.bg,
    surface: base.surface,
    surfaceSubtle: base["surface-subtle"],
    surfaceElevated: base["surface-elevated"],
    border: base.border,
    borderStrong: base["border-strong"],
    text: base.text,
    muted: base.muted,
    primary: base.primary,
    primaryHover: base["primary-hover"],
    primaryForeground: base["primary-foreground"],
    primaryTint: alphaHex(base.primary, dark ? 0.16 : 0.1),
    primaryTintSubtle: alphaHex(base.primary, dark ? 0.09 : 0.05),
    primaryBorder: alphaHex(base.primary, dark ? 0.42 : 0.35),
    accent: base.accent,
    accentSurface: base["accent-surface"],
    accentInk: mixHex(base.accent, base.text, 0.72),
    success: base.success,
    successSurface: base["success-surface"],
    successInk: mixHex(base.success, base.text, 0.6),
    successBorder: alphaHex(base.success, dark ? 0.4 : 0.3),
    warning: base.warning,
    warningSurface: base["warning-surface"],
    warningInk: mixHex(base.warning, base.text, 0.6),
    warningBorder: alphaHex(base.warning, dark ? 0.42 : 0.35),
    danger: base.danger,
    dangerSurface: base["danger-surface"],
    dangerInk: mixHex(base.danger, base.text, 0.6),
    dangerBorder: alphaHex(base.danger, dark ? 0.45 : 0.38),
    info: base.info,
    infoSurface: base["info-surface"],
    infoInk: mixHex(base.info, base.text, 0.6),
    infoBorder: alphaHex(base.info, dark ? 0.4 : 0.3),
    sageSurface: dark ? palette.sage[950] : palette.sage[50],
    sageInk: dark ? palette.sage[200] : palette.sage[800],
    periwinkleSurface: dark ? palette.periwinkle[950] : palette.periwinkle[50],
    periwinkleInk: dark ? palette.periwinkle[200] : palette.periwinkle[800],
    backdrop: dark ? "rgba(11, 12, 12, 0.78)" : "rgba(28, 30, 29, 0.44)",
    shadowColor: dark ? "#000000" : "#1c1e1d",
    print: printColors,
  };
}

type ThemeColors = ReturnType<typeof buildColors>;

export interface ClinicalTheme {
  scheme: "light" | "dark";
  dark: boolean;
  preference: ThemePreference;
  setPreference: (next: ThemePreference) => void;
  colors: ThemeColors;
  radius: typeof radius;
  spacing: typeof spacing;
  layout: typeof layout;
}

const lightColors = buildColors("light");
const darkColors = buildColors("dark");

const ThemeContext = createContext<ClinicalTheme>({
  scheme: "light",
  dark: false,
  preference: "system",
  setPreference: () => undefined,
  colors: lightColors,
  radius,
  spacing,
  layout,
});

function readStoredPreference(): ThemePreference {
  try {
    const stored = platform.getThemePreference?.();
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    return "system";
  }
  return "system";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredPreference);
  const scheme: "light" | "dark" =
    preference === "system" ? (system === "dark" ? "dark" : "light") : preference;

  const value = useMemo<ClinicalTheme>(
    () => ({
      scheme,
      dark: scheme === "dark",
      preference,
      setPreference(next) {
        setPreferenceState(next);
        storePreference(next);
      },
      colors: scheme === "dark" ? darkColors : lightColors,
      radius,
      spacing,
      layout,
    }),
    [scheme, preference],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

function storePreference(next: ThemePreference) {
  try {
    platform.setThemePreference?.(next);
  } catch {
    return;
  }
}

export function useTheme() {
  return useContext(ThemeContext);
}
