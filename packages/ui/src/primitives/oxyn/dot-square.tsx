// Adapted from lokidotdev/oxyn-frontend (MIT)

import type { HTMLAttributes } from "react";
import { LoaderCanvas } from "./loader-canvas";
import { withDefaults } from "./mix";
import { sheetMixScene, sheetSettle, sheetShape, sheetTargets } from "./sheet";
import type { SheetSettings } from "./sheet";
import {
  editMotion,
  idleMotion,
  loadMotion,
  planMotion,
  processMotion,
  readMotion,
  streamMotion,
  thinkMotion,
} from "./sheet-motions";

export type DotSquareAnimation =
  "think" | "idle" | "process" | "load" | "read" | "edit" | "stream" | "plan";

export interface DotSquareProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  animation?: DotSquareAnimation | undefined;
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
  trail?: number | undefined;
  progress?: number | undefined;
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
  trail: number;
  progress: number | undefined;
  thinkDirection: "out" | "in";
  processDirection: "right" | "left";
}

const ANIMATIONS = new Set<DotSquareAnimation>([
  "think",
  "idle",
  "process",
  "load",
  "read",
  "edit",
  "stream",
  "plan",
]);

const DEFAULTS: Motion = {
  duration: 1.6,
  gap: 0.3,
  ringWidth: 0.35,
  ripple: 0,
  spread: 0.9,
  trail: 3,
  progress: undefined,
  thinkDirection: "out",
  processDirection: "right",
};

const OWN: Partial<Record<DotSquareAnimation, Partial<Motion>>> = {
  read: { duration: 3.5, gap: 0.4 },
  plan: { duration: 4, gap: 0.6 },
};

type Settings = SheetSettings & Motion & { animation: DotSquareAnimation };

function targetsOf(s: Settings) {
  return {
    ...sheetTargets(s),
    ...thinkMotion.targets({ ...s, direction: s.thinkDirection }),
    ...idleMotion.targets(s),
    ...processMotion.targets({ ...s, direction: s.processDirection }),
    ...readMotion.targets(s),
    ...streamMotion.targets(s),
    ...planMotion.targets(s),
    mix_think: s.animation === "think" ? 1 : 0,
    mix_idle: s.animation === "idle" ? 1 : 0,
    mix_process: s.animation === "process" ? 1 : 0,
    mix_load: s.animation === "load" ? 1 : 0,
    mix_read: s.animation === "read" ? 1 : 0,
    mix_edit: s.animation === "edit" ? 1 : 0,
    mix_stream: s.animation === "stream" ? 1 : 0,
    mix_plan: s.animation === "plan" ? 1 : 0,
  };
}

function scene() {
  return sheetMixScene<
    DotSquareAnimation,
    | "duration"
    | "gap"
    | "ringWidth"
    | "inward"
    | "ripple"
    | "spread"
    | "leftward"
    | "trail"
    | "determinate"
    | "progress"
  >([
    { key: "mix_think", motion: thinkMotion },
    { key: "mix_idle", motion: idleMotion },
    { key: "mix_process", motion: processMotion },
    { key: "mix_load", motion: loadMotion },
    { key: "mix_read", motion: readMotion },
    { key: "mix_edit", motion: editMotion },
    { key: "mix_stream", motion: streamMotion },
    { key: "mix_plan", motion: planMotion },
  ]);
}

const shape = sheetShape("square");

export function DotSquare({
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
  trail,
  progress,
  direction,
  color = "currentColor",
  minOpacity = 0.28,
  paused = false,
  label = "Processando",
  decorative = false,
  ...rest
}: DotSquareProps) {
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
      trail,
      progress,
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
