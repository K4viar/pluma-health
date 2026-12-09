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

type ClinicalColor = "bg" | "surface" | "border" | "text" | "body" | "muted";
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
  | "primary-foreground"
  | "release"
  | "release-surface"
  | "focus";
type Appearance = "light" | "dark";
type Theme = {
  colors: Record<ThemeColor, HexColor>;
  softShadow: string;
  elevatedShadow: string;
  grainOpacity: number;
};

export const themes = {
  light: {
    colors: {
      bg: "#f6f3ea",
      surface: "#fffdf8",
      "surface-subtle": "#eee9dc",
      "surface-elevated": "#ffffff",
      border: "#e0dacb",
      "border-strong": "#cbc3b0",
      text: "#17302a",
      body: "#2d3d38",
      muted: "#5a6761",
      primary: "#134e40",
      "primary-hover": "#0c3b30",
      "primary-foreground": "#fffdf8",
      accent: "#5b63c2",
      "accent-surface": "#f2f3fb",
      success: "#157a5b",
      "success-surface": "#e2ebe2",
      warning: "#6f4a12",
      "warning-surface": "#f6ead2",
      danger: "#b62d38",
      "danger-surface": "#fbf1f2",
      info: "#1d6f8a",
      "info-surface": "#eff6f8",
      release: "#574b84",
      "release-surface": "#ece7f5",
      focus: "#a87a2e",
    },
    softShadow: "0 1px 2px rgba(23, 48, 42, 0.05)",
    elevatedShadow: "0 8px 24px rgba(23, 48, 42, 0.08)",
    grainOpacity: 0.032,
  },
  dark: {
    colors: {
      bg: "#0f1a15",
      surface: "#16211b",
      "surface-subtle": "#1a2820",
      "surface-elevated": "#1e2d25",
      border: "#26332c",
      "border-strong": "#38473d",
      text: "#f0efe7",
      body: "#d5dbd3",
      muted: "#9aa89e",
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
      release: "#c9bfe9",
      "release-surface": "#241e33",
      focus: "#d9a75c",
    },
    softShadow: "0 1px 2px rgba(0, 0, 0, 0.28)",
    elevatedShadow: "0 12px 32px rgba(0, 0, 0, 0.4)",
    grainOpacity: 0.038,
  },
} as const satisfies Record<Appearance, Theme>;

export const printColors = {
  bg: themes.light.colors.surface,
  surface: themes.light.colors.surface,
  border: themes.light.colors.border,
  text: themes.light.colors.text,
  body: themes.light.colors.body,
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
  card: 20,
  "card-lg": 24,
} as const;

export const layout = {
  pageGutter: 24,
} as const;

// Font decision (Fase 0, verificado no commercial em main 81c4229b):
// o site commercial usa stacks de sistema em public/style.css (serifada
// "Iowan Old Style"/Palatino/Georgia; sans system-ui) e não tem @font-face —
// os woff2 em public/fonts/ servem só os replays de demo do app. O app já
// auto-hospeda Inter/Newsreader/IBM Plex Mono em apps/web/src/fonts.css
// (offline, sem CDN), e as três famílias são SIL OFL 1.1, então os tokens
// mantêm os nomes das fontes empacotadas em vez de adotar os stacks do site.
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

// UI base 14px (era 13px nos componentes), corpo de texto 16px/1.6.
// Títulos usam a pilha serifada em peso 400 com clamp na web; no nativo
// vale sizePx (o piso do clamp), sem clamp. Não há terceiro tamanho de
// texto além de ui/body/título/seção.
export const typeScale = {
  ui: { sizePx: 14, lineHeight: 1.5 },
  body: { sizePx: 16, lineHeight: 1.6 },
  title: {
    sizePx: 28,
    fluid: "clamp(1.75rem, 1.25rem + 2vw, 2.5rem)",
    lineHeight: 1.08,
    letterSpacing: "-0.03em",
    weight: 400,
  },
  section: {
    sizePx: 22,
    fluid: "clamp(1.375rem, 1.125rem + 1vw, 1.75rem)",
    lineHeight: 1.15,
    letterSpacing: "-0.03em",
    weight: 400,
  },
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
