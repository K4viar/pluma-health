// Adapted from lokidotdev/oxyn-frontend (MIT)

import type { HTMLAttributes } from "react";
import { LoaderCanvas } from "./loader-canvas";
import { withDefaults } from "./mix";
import { sheetMixScene, sheetSettle, sheetShape, sheetTargets } from "./sheet";
import type { SheetSettings } from "./sheet";
import {
  awaitMotion,
  idleMotion,
  loadMotion,
  pingMotion,
  processMotion,
  searchMotion,
  thinkMotion,
  uploadMotion,
} from "./sheet-motions";

export type DotCircleAnimation =
  "think" | "idle" | "process" | "load" | "ping" | "upload" | "await" | "search";

export interface DotCircleProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  animation?: DotCircleAnimation | undefined;
  dotShape?: "round" | "square" | undefined;
  dotSize?: number | undefined;
  scale?: number | undefined;
  density?: number | undefined;
  size?: number | undefined;
  duration?: number | undefined;
  gap?: number | undefined;
  ringWidth?: number | undefined;
  ripple?: number | undefined;
  spread?: number | undefined;
  wait?: number | undefined;
  direction?: "out" | "in" | "right" | "left" | undefined;
  color?: string | undefined;
  minOpacity?: number | undefined;
  paused?: boolean | undefined;
  label?: string | undefined;
  decorative?: boolean | undefined;
}

interface Motion {
  duration: number;
  gap: number;
  ringWidth: number;
  ripple: number;
  spread: number;
  wait: number;
  thinkDirection: "out" | "in";
  processDirection: "right" | "left";
}

const ANIMATIONS = new Set<DotCircleAnimation>([
  "think",
  "idle",
  "process",
  "load",
  "ping",
  "upload",
  "await",
  "search",
]);

const DEFAULTS: Motion = {
  duration: 1.6,
  gap: 0.3,
  ringWidth: 0.35,
  ripple: 0,
  spread: 0.9,
  wait: 0.35,
  thinkDirection: "out",
  processDirection: "right",
};

const OWN: Partial<Record<DotCircleAnimation, Partial<Motion>>> = {
  ping: { duration: 0.9, gap: 0.5, ringWidth: 0.3 },
  upload: { duration: 1.1, gap: 0.4 },
  await: { duration: 2.4, gap: 0.6 },
  search: { duration: 2 },
};

type Settings = SheetSettings & Motion & { animation: DotCircleAnimation };

function targetsOf(s: Settings) {
  return {
    ...sheetTargets(s),
    ...thinkMotion.targets({ ...s, direction: s.thinkDirection }),
    ...idleMotion.targets(s),
    ...processMotion.targets({ ...s, direction: s.processDirection }),
    ...pingMotion.targets(s),
    ...uploadMotion.targets(s),
    ...awaitMotion.targets(s),
    ...searchMotion.targets(s),
    mix_think: s.animation === "think" ? 1 : 0,
    mix_idle: s.animation === "idle" ? 1 : 0,
    mix_process: s.animation === "process" ? 1 : 0,
    mix_load: s.animation === "load" ? 1 : 0,
    mix_ping: s.animation === "ping" ? 1 : 0,
    mix_upload: s.animation === "upload" ? 1 : 0,
    mix_await: s.animation === "await" ? 1 : 0,
    mix_search: s.animation === "search" ? 1 : 0,
  };
}

function scene() {
  return sheetMixScene<
    DotCircleAnimation,
    "duration" | "gap" | "ringWidth" | "inward" | "ripple" | "spread" | "leftward" | "wait"
  >([
    { key: "mix_think", motion: thinkMotion },
    { key: "mix_idle", motion: idleMotion },
    { key: "mix_process", motion: processMotion },
    { key: "mix_load", motion: loadMotion },
    { key: "mix_ping", motion: pingMotion },
    { key: "mix_upload", motion: uploadMotion },
    { key: "mix_await", motion: awaitMotion },
    { key: "mix_search", motion: searchMotion },
  ]);
}

const shape = sheetShape("circle");

export function DotCircle({
  animation = "think",
  dotShape = "round",
  dotSize,
  scale,
  density,
  size = 24,
  duration,
  gap,
  ringWidth,
  ripple,
  spread,
  wait,
  direction,
  color = "currentColor",
  minOpacity = 0.28,
  paused = false,
  label = "Carregando",
  decorative = false,
  ...rest
}: DotCircleProps) {
  const active = ANIMATIONS.has(animation) ? animation : "think";
  const resolvedDensity = density ?? (size <= 22 ? 5 : size <= 38 ? 7 : size <= 76 ? 9 : 11);
  const resolvedDotSize = dotSize ?? Math.max(1.35, Math.min(2.6, size * 0.062));
  const resolvedScale = scale ?? (size <= 40 ? 1.7 : 1.5);
  const motion = withDefaults(
    { ...DEFAULTS, ...OWN[active] },
    {
      duration,
      gap,
      ringWidth,
      ripple,
      spread,
      wait,
      thinkDirection: direction === "out" || direction === "in" ? direction : undefined,
      processDirection: direction === "right" || direction === "left" ? direction : undefined,
    },
  );
  const settings: Settings = {
    animation: active,
    dotShape,
    dotSize: resolvedDotSize,
    scale: resolvedScale,
    density: resolvedDensity,
    size,
    color,
    minOpacity,
    paused,
    ...motion,
  };

  return (
    <LoaderCanvas
      settings={settings}
      targets={targetsOf}
      shape={shape}
      settle={sheetSettle}
      scene={scene}
      label={label}
      decorative={decorative}
      {...rest}
    />
  );
}
