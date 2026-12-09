import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  layout,
  motion,
  palette,
  printColors,
  radius,
  spacing,
  themes,
  typeScale,
  typography,
} from "../src";

const destinations = join(import.meta.dirname, "../generated");
const check = process.argv.includes("--check");

function variables(prefix: string, values: Readonly<Record<string, string>>): string[] {
  return Object.entries(values).map(([name, value]) => `--${prefix}${name}: ${value};`);
}

function block(selector: string, declarations: readonly string[]): string[] {
  return [`${selector} {`, ...declarations.map((declaration) => "  " + declaration), "}"];
}

function scale(length: (px: number) => string) {
  const radii = Object.fromEntries(Object.entries(radius).map(([size, px]) => [size, length(px)]));
  const durations = Object.fromEntries(
    Object.entries(motion.durationsMs).map(([name, ms]) => [name, `${ms}ms`]),
  );
  return [
    `--spacing: ${length(spacing)};`,
    ...variables("radius-", radii),
    `--default-transition-duration: ${motion.durationMs}ms;`,
    `--default-transition-timing-function: ${motion.easing};`,
    ...variables("motion-duration-", durations),
    ...variables("ease-", motion.easings),
  ];
}

const fontSans = [typography.sans, ...typography.webFallback].join(", ");
const fontSerif = [typography.serif, ...typography.serifFallback].join(", ");
const fontMono = [typography.mono, ...typography.monoFallback].join(", ");

type TypeEntry = {
  sizePx: number;
  fluid?: string;
  lineHeight: number;
  letterSpacing?: string;
  weight?: number;
};

function typeVariables(size: (entry: TypeEntry) => string): string[] {
  const entries: [string, TypeEntry][] = [
    ["ui", typeScale.ui],
    ["body", typeScale.body],
    ["title", typeScale.title],
    ["section", typeScale.section],
  ];
  return entries.flatMap(([name, entry]) => [
    `--font-size-${name}: ${size(entry)};`,
    `--leading-${name}: ${entry.lineHeight};`,
    ...(entry.letterSpacing ? [`--tracking-${name}: ${entry.letterSpacing};`] : []),
    ...(entry.weight ? [`--font-weight-${name}: ${entry.weight};`] : []),
  ]);
}

const colors = Object.entries(palette).flatMap(([name, values]) =>
  variables(`color-${name}-`, values),
);
const webAliases = Object.fromEntries(
  Object.keys(themes.light.colors).map((role) => [role, `var(--clinical-${role})`]),
);
const webAppearances = Object.entries(themes).flatMap(([appearance, theme]) =>
  block(appearance === "light" ? ":root" : ".dark", [
    `color-scheme: ${appearance};`,
    ...variables("clinical-", theme.colors),
    `--clinical-shadow-soft: ${theme.softShadow};`,
    `--clinical-shadow-elevated: ${theme.elevatedShadow};`,
    `--clinical-grain-opacity: ${theme.grainOpacity};`,
  ]).concat(""),
);
const web = [
  ...block("@theme inline", variables("color-clinical-", webAliases)),
  "",
  ...block("@theme", [
    ...colors,
    ...scale((value) => `${value / 16}rem`),
    "--font-sans:",
    `  ${fontSans};`,
    `--font-serif: ${fontSerif};`,
    `--font-mono: ${fontMono};`,
  ]),
  "",
  ...block(":root", [
    "--clinical-font-sans:",
    `  ${fontSans};`,
    `--clinical-font-serif: ${fontSerif};`,
    "--clinical-font-mono:",
    `  ${fontMono};`,
    `--clinical-print-bg: ${printColors.bg};`,
    `--clinical-print-text: ${printColors.text};`,
    ...typeVariables((entry) => entry.fluid ?? `${entry.sizePx / 16}rem`),
    `--layout-page-gutter: ${layout.pageGutter / 16}rem;`,
  ]),
  "",
  ...webAppearances,
  ...block("@media print", [
    ":root,",
    ...block(".dark", ["color-scheme: light;", ...variables("clinical-", printColors)]),
  ]),
  "",
].join("\n");

const nativeAppearances = Object.entries(themes).flatMap(([appearance, theme]) =>
  block(`@variant ${appearance}`, [
    ...variables("color-clinical-", theme.colors),
    `--shadow-soft: ${theme.softShadow};`,
    `--shadow-elevated: ${theme.elevatedShadow};`,
  ]),
);
const native = [
  ...block("@theme", [
    ...colors,
    ...scale((value) => `${value}px`),
    ...typeVariables((entry) => `${entry.sizePx}px`),
    `--layout-page-gutter: ${layout.pageGutter}px;`,
    `--font-sans: "${typography.sans}";`,
    `--font-serif: "${typography.serif}";`,
    `--font-mono: ${typography.mono};`,
  ]),
  "",
  ...block("@layer theme", block(":root", nativeAppearances)),
  "",
].join("\n");

for (const [filename, contents] of [
  ["web.css", web],
  ["uniwind.css", native],
] as const) {
  const path = join(destinations, filename);
  if (existsSync(path) && readFileSync(path, "utf8") === contents) continue;
  if (check) {
    process.stderr.write(`${filename} desatualizado. Execute bun run tokens:generate.\n`);
    process.exitCode = 1;
    continue;
  }
  mkdirSync(destinations, { recursive: true });
  const next = path + "." + process.pid + ".tmp";
  try {
    writeFileSync(next, contents, "utf8");
    renameSync(next, path);
  } finally {
    rmSync(next, { force: true });
  }
}
