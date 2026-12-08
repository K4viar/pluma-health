// Adapted from lokidotdev/oxyn-frontend (MIT)

import type { HTMLAttributes } from "react";
import { BLEND_SETTLE } from "./glide";
import { LoaderCanvas } from "./loader-canvas";
import type { MixKey } from "./mix";
import {
  WAVE_ANIMATIONS,
  WAVE_TIMING,
  waveBlendSettle,
  waveScene,
  waveShape,
  waveTargets,
} from "./waves";
import type { WaveAlign, WaveAnimation, WaveMix, WaveSettings } from "./waves";

export type WaveBarsAnimation = WaveAnimation;

export interface WaveBarsProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  animation?: WaveBarsAnimation | undefined;
  bars?: number | undefined;
  barWidth?: number | undefined;
  gap?: number | undefined;
  radius?: number | undefined;
  minHeight?: number | undefined;
  maxHeight?: number | undefined;
  duration?: number | undefined;
  stagger?: number | undefined;
  progress?: number | undefined;
  steps?: number | undefined;
  current?: number | undefined;
  align?: WaveAlign | undefined;
  size?: number | undefined;
  color?: string | undefined;
  minOpacity?: number | undefined;
  paused?: boolean | undefined;
  label?: string | undefined;
  decorative?: boolean | undefined;
}

const ANIMATION_SET = new Set<WaveBarsAnimation>(WAVE_ANIMATIONS);

type Settings = WaveSettings & { animation: WaveBarsAnimation };

function targetsOf(s: Settings) {
  return {
    ...waveTargets(s),
    mix_think: s.animation === "think" ? 1 : 0,
    mix_idle: s.animation === "idle" ? 1 : 0,
    mix_process: s.animation === "process" ? 1 : 0,
    mix_load: s.animation === "load" ? 1 : 0,
    mix_read: s.animation === "read" ? 1 : 0,
    mix_write: s.animation === "write" ? 1 : 0,
    mix_upload: s.animation === "upload" ? 1 : 0,
    mix_edit: s.animation === "edit" ? 1 : 0,
    mix_plan: s.animation === "plan" ? 1 : 0,
    mix_reason: s.animation === "reason" ? 1 : 0,
    mix_search: s.animation === "search" ? 1 : 0,
    mix_ping: s.animation === "ping" ? 1 : 0,
  };
}

function scene() {
  const mix: WaveMix = {};
  return waveScene<Settings, MixKey<WaveBarsAnimation>>((v) => {
    mix.think = v.mix_think;
    mix.idle = v.mix_idle;
    mix.process = v.mix_process;
    mix.load = v.mix_load;
    mix.read = v.mix_read;
    mix.write = v.mix_write;
    mix.upload = v.mix_upload;
    mix.edit = v.mix_edit;
    mix.plan = v.mix_plan;
    mix.reason = v.mix_reason;
    mix.search = v.mix_search;
    mix.ping = v.mix_ping;
    return mix;
  });
}

export function WaveBars({
  animation = "think",
  bars,
  barWidth,
  gap,
  radius,
  minHeight,
  maxHeight,
  duration,
  stagger,
  progress,
  steps = 3,
  current = 1,
  align = "center",
  size = 24,
  color = "currentColor",
  minOpacity = 0.35,
  paused = false,
  label = "Ouvindo",
  decorative = false,
  ...rest
}: WaveBarsProps) {
  const active = ANIMATION_SET.has(animation) ? animation : "think";
  const timing = WAVE_TIMING[active];
  const resolvedBars = bars ?? (size <= 20 ? 5 : size <= 36 ? 7 : 9);
  const resolvedBarWidth = barWidth ?? Math.max(1.6, Math.min(6, size * 0.095));
  const resolvedGap = gap ?? Math.max(1.2, Math.min(6, size * 0.08));
  const resolvedRadius = radius ?? resolvedBarWidth / 2;
  const resolvedMinHeight = minHeight ?? Math.max(2, Math.min(15, size * 0.2));
  const resolvedMaxHeight = maxHeight ?? Math.max(resolvedMinHeight + 4, Math.min(60, size * 0.78));

  const settings: Settings = {
    animation: active,
    bars: resolvedBars,
    barWidth: resolvedBarWidth,
    gap: resolvedGap,
    radius: resolvedRadius,
    minHeight: resolvedMinHeight,
    maxHeight: resolvedMaxHeight,
    duration: duration ?? timing.duration,
    stagger: stagger ?? timing.stagger,
    progress,
    steps,
    current,
    align,
    size,
    color,
    minOpacity,
    paused,
  };

  return (
    <LoaderCanvas
      settings={settings}
      targets={targetsOf}
      shape={waveShape}
      settle={waveBlendSettle(BLEND_SETTLE)}
      scene={scene}
      label={label}
      decorative={decorative}
      {...rest}
    />
  );
}
