type HexColor = `#${string}`;

export const palette = {
  sage: {
    50: "#f1f7f5",
    100: "#daeae4",
    200: "#b5d6cb",
    300: "#85beac",
    400: "#5ac4ac",
    500: "#349c87",
    600: "#227b6a",
    700: "#196154",
    800: "#144d46",
    900: "#103c36",
    950: "#08241e",
  },
  periwinkle: {
    50: "#f2f3fb",
    100: "#e3e6f8",
    200: "#cbd1f3",
    300: "#aab3eb",
    400: "#929bf0",
    500: "#717ad9",
    600: "#5b63c2",
    700: "#474fa8",
    800: "#3a4086",
    900: "#31366e",
    950: "#181b30",
  },
} as const satisfies Record<string, Record<number, HexColor>>;

type ClinicalColor = "bg" | "surface" | "border" | "text" | "muted";
type SemanticColor = "accent" | "success" | "warning" | "danger" | "info";
type ThemeColor =
  | ClinicalColor
  | SemanticColor
  | `${SemanticColor}-surface`
  | "surface-subtle"
  | "surface-elevated"
  | "border-strong"
  | "primary"
  | "primary-hover"
  | "primary-foreground";
type Appearance = "light" | "dark";
type Theme = { colors: Record<ThemeColor, HexColor>; softShadow: string; grainOpacity: number };

export const themes = {
  light: {
    colors: {
      bg: "#f5f3ee",
      surface: "#ffffff",
      "surface-subtle": "#efede7",
      "surface-elevated": "#fdfcfa",
      border: "#e5e2d9",
      "border-strong": "#d2cec3",
      text: "#1c1e1d",
      muted: "#626764",
      primary: "#144d46",
      "primary-hover": "#0e3b35",
      "primary-foreground": "#fdfcfa",
      accent: "#5b63c2",
      "accent-surface": "#f2f3fb",
      success: "#157a5b",
      "success-surface": "#f1f7f4",
      warning: "#a46610",
      "warning-surface": "#faf6ec",
      danger: "#b62d38",
      "danger-surface": "#fbf1f2",
      info: "#1d6f8a",
      "info-surface": "#eff6f8",
    },
    softShadow: "0 1px 2px rgba(28, 30, 29, 0.04)",
    grainOpacity: 0.032,
  },
  dark: {
    colors: {
      bg: "#0b0c0c",
      surface: "#111312",
      "surface-subtle": "#161918",
      "surface-elevated": "#1b1f1e",
      border: "#212624",
      "border-strong": "#303835",
      text: "#eeede8",
      muted: "#959a96",
      primary: "#5ac4ac",
      "primary-hover": "#7dd4c0",
      "primary-foreground": "#08241e",
      accent: "#929bf0",
      "accent-surface": "#181b30",
      success: "#45c99e",
      "success-surface": "#0d211b",
      warning: "#e8b14a",
      "warning-surface": "#231c0d",
      danger: "#eb6b75",
      "danger-surface": "#271316",
      info: "#63b7d1",
      "info-surface": "#0e222a",
    },
    softShadow: "0 1px 2px rgba(0, 0, 0, 0.28)",
    grainOpacity: 0.038,
  },
} as const satisfies Record<Appearance, Theme>;

export const printColors = {
  bg: themes.light.colors.surface,
  surface: themes.light.colors.surface,
  border: themes.light.colors.border,
  text: themes.light.colors.text,
  muted: themes.light.colors.muted,
} as const satisfies Record<ClinicalColor, HexColor>;

export const spacing = 4;
export const radius = {
  xs: 2,
  sm: 4,
  md: 6,
  lg: 10,
  xl: 12,
  "2xl": 14,
  "3xl": 16,
  "4xl": 20,
} as const;

export const typography = {
  sans: "Inter",
  serif: "Newsreader",
  mono: '"IBM Plex Mono"',
  webFallback: [
    "ui-sans-serif",
    "system-ui",
    "-apple-system",
    "BlinkMacSystemFont",
    '"Segoe UI"',
    "sans-serif",
  ],
  serifFallback: ["Georgia", '"Times New Roman"', "serif"],
  monoFallback: ["ui-monospace", "SFMono-Regular", "Menlo", "Monaco", "Consolas", "monospace"],
} as const;

export const motion = {
  durationMs: 120,
  durationsMs: {
    fast: 100,
    normal: 150,
    slow: 210,
  },
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  easings: {
    standard: "cubic-bezier(0.2, 0, 0, 1)",
    enter: "cubic-bezier(0.16, 1, 0.3, 1)",
    exit: "cubic-bezier(0.4, 0, 1, 1)",
    spring: "cubic-bezier(0.2, 0, 0, 1)",
  },
} as const;
