// Adapted from lokidotdev/oxyn-frontend (MIT)

import type { HTMLAttributes } from "react";
import { ARC_ANIMATIONS, arcMixSettle, arcScene, arcShape, arcTargets } from "./arcs";
import type { ArcAnimation, ArcMotion, ArcSettings } from "./arcs";
import { LoaderCanvas } from "./loader-canvas";
import type { MixKey } from "./mix";

export type ArcRingsAnimation = ArcAnimation;

export interface ArcRingsProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  animation?: ArcRingsAnimation | undefined;
  lines?: number | undefined;
  cuts?: number | undefined;
  cutSpacing?: number | undefined;
  lineSpacing?: number | undefined;
  lineWidth?: number | undefined;
  speed?: number | undefined;
  alternate?: boolean | undefined;
  active?: number | undefined;
  progress?: number | undefined;
  size?: number | undefined;
  color?: string | undefined;
  minOpacity?: number | undefined;
  paused?: boolean | undefined;
  label?: string | undefined;
  decorative?: boolean | undefined;
}

const ANIMATION_SET = new Set<ArcRingsAnimation>(ARC_ANIMATIONS);

type Settings = ArcSettings & { animation: ArcRingsAnimation };

function targetsOf(s: Settings) {
  return {
    ...arcTargets(s),
    mix_load: s.animation === "load" ? 1 : 0,
    mix_work: s.animation === "work" ? 1 : 0,
    mix_plan: s.animation === "plan" ? 1 : 0,
    mix_assemble: s.animation === "assemble" ? 1 : 0,
    mix_process: s.animation === "process" ? 1 : 0,
    mix_run: s.animation === "run" ? 1 : 0,
    mix_think: s.animation === "think" ? 1 : 0,
    mix_search: s.animation === "search" ? 1 : 0,
    mix_write: s.animation === "write" ? 1 : 0,
    mix_parallel: s.animation === "parallel" ? 1 : 0,
    mix_transfer: s.animation === "transfer" ? 1 : 0,
  };
}

function scene() {
  const mix: ArcMotion = {
    load: 0,
    work: 0,
    plan: 0,
    assemble: 0,
    process: 0,
    run: 0,
    think: 0,
    search: 0,
    write: 0,
    parallel: 0,
    transfer: 0,
  };
  return arcScene<Settings, MixKey<ArcRingsAnimation>>((v) => {
    mix.load = v.mix_load;
    mix.work = v.mix_work;
    mix.plan = v.mix_plan;
    mix.assemble = v.mix_assemble;
    mix.process = v.mix_process;
    mix.run = v.mix_run;
    mix.think = v.mix_think;
    mix.search = v.mix_search;
    mix.write = v.mix_write;
    mix.parallel = v.mix_parallel;
    mix.transfer = v.mix_transfer;
    return mix;
  });
}

export function ArcRings({
  animation = "load",
  lines,
  cuts = 3,
  cutSpacing = 30,
  lineSpacing,
  lineWidth,
  speed = 0.35,
  alternate = true,
  active,
  progress,
  size = 24,
  color = "currentColor",
  minOpacity = 0.38,
  paused = false,
  label = "Verificando",
  decorative = false,
  ...rest
}: ArcRingsProps) {
  const playing = ANIMATION_SET.has(animation) ? animation : "load";
  const resolvedLines = lines ?? (size <= 20 ? 2 : 3);
  const resolvedLineWidth = lineWidth ?? Math.max(1.25, Math.min(2.2, size * 0.062));
  const resolvedLineSpacing = lineSpacing ?? Math.max(2.6, Math.min(8, size * 0.165));

  const settings: Settings = {
    animation: playing,
    lines: resolvedLines,
    cuts,
    cutSpacing,
    lineSpacing: resolvedLineSpacing,
    lineWidth: resolvedLineWidth,
    speed,
    alternate,
    active,
    progress,
    size,
    color,
    minOpacity,
    paused,
  };

  return (
    <LoaderCanvas
      settings={settings}
      targets={targetsOf}
      shape={arcShape}
      settle={arcMixSettle}
      scene={scene}
      label={label}
      decorative={decorative}
      {...rest}
    />
  );
}
