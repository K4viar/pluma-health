// Adapted from lokidotdev/oxyn-frontend (MIT)

import type { HTMLAttributes } from "react";
import { LoaderCanvas } from "./loader-canvas";
import type { MixKey } from "./mix";
import { NOISE_ANIMATIONS, noiseScene, noiseSettle, noiseTargets } from "./noise-rings-engine";
import type { NoiseAnimation, NoiseMotion, NoiseSettings } from "./noise-rings-engine";

export type NoiseRingsAnimation = NoiseAnimation;

export interface NoiseRingsProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  /** Which animation the rings run. Changing it smoothly morphs between states. */
  animation?: NoiseRingsAnimation | undefined;
  /** Voice intensity (0–1) while `animation` is `voice`. */
  level?: number | undefined;
  /** Direction while `animation` is `transfer`: `"out"` (sending) or `"in"` (receiving). */
  direction?: "out" | "in" | undefined;
  /** Tokens per second while `animation` is `stream`. */
  rate?: number | undefined;
  /** Number of concentric rings (1–5). Defaults scale with `size`. */
  lines?: number | undefined;
  /** Stroke width of each ring in px. Defaults scale with `size`. */
  lineWidth?: number | undefined;
  /** Maximum noise displacement in px. Defaults scale with `size`. */
  amplitude?: number | undefined;
  /** Spatial frequency around the ring. */
  frequency?: number | undefined;
  /** Noise drift speed. */
  speed?: number | undefined;
  /** Cycle duration in seconds. */
  duration?: number | undefined;
  /** Phase offset between adjacent rings. */
  spread?: number | undefined;
  /** Gap between adjacent rings in px. Defaults scale with `size`. */
  lineSpacing?: number | undefined;
  /** Square canvas size in px. */
  size?: number | undefined;
  /** Stroke color; supports `"currentColor"`, CSS custom properties (`var(--...)`), or hex/rgb. */
  color?: string | undefined;
  /** Opacity of the innermost ring (0–1). */
  minOpacity?: number | undefined;
  /** Smoothly coast to a stop on the current frame. */
  paused?: boolean | undefined;
  /** Accessible status label (Portuguese default). Ignored when `decorative` is true. */
  label?: string | undefined;
  /** Hides from assistive tech when rendered inside an already-labeled status or button. */
  decorative?: boolean | undefined;
}

type Settings = NoiseSettings & { animation: NoiseRingsAnimation };

const DURATIONS: Partial<Record<NoiseRingsAnimation, number>> = {
  respond: 3.2,
  listen: 2.7,
  ponder: 5.7,
  decide: 3.8,
  transfer: 2.4,
  analyze: 7.6,
  search: 4.8,
};

const SPEEDS: Partial<Record<NoiseRingsAnimation, number>> = {
  think: 0.7,
  voice: 0.7,
};

function targetsOf(s: Settings) {
  return {
    ...noiseTargets(s),
    mix_think: s.animation === "think" ? 1 : 0,
    mix_respond: s.animation === "respond" ? 1 : 0,
    mix_listen: s.animation === "listen" ? 1 : 0,
    mix_ponder: s.animation === "ponder" ? 1 : 0,
    mix_decide: s.animation === "decide" ? 1 : 0,
    mix_voice: s.animation === "voice" ? 1 : 0,
    mix_transfer: s.animation === "transfer" ? 1 : 0,
    mix_stream: s.animation === "stream" ? 1 : 0,
    mix_analyze: s.animation === "analyze" ? 1 : 0,
    mix_search: s.animation === "search" ? 1 : 0,
  };
}

function scene() {
  const mix: NoiseMotion = {
    think: 0,
    respond: 0,
    listen: 0,
    ponder: 0,
    decide: 0,
    voice: 0,
    transfer: 0,
    stream: 0,
    analyze: 0,
    search: 0,
  };
  return noiseScene<Settings, MixKey<NoiseRingsAnimation>>((v) => {
    mix.think = v.mix_think;
    mix.respond = v.mix_respond;
    mix.listen = v.mix_listen;
    mix.ponder = v.mix_ponder;
    mix.decide = v.mix_decide;
    mix.voice = v.mix_voice;
    mix.transfer = v.mix_transfer;
    mix.stream = v.mix_stream;
    mix.analyze = v.mix_analyze;
    mix.search = v.mix_search;
    return mix;
  });
}

export function NoiseRings({
  animation = "think",
  level = 0.5,
  direction = "out",
  rate = 6,
  lines,
  lineWidth,
  amplitude,
  frequency = 0.85,
  speed,
  duration,
  spread = 0.14,
  lineSpacing,
  size = 32,
  color = "currentColor",
  minOpacity = 0.32,
  paused = false,
  label = "Processando",
  decorative = false,
  ...rest
}: NoiseRingsProps) {
  const active = NOISE_ANIMATIONS.includes(animation) ? animation : "think";
  const resolvedLines = lines ?? (size <= 24 ? 3 : 4);
  const resolvedLineWidth = lineWidth ?? (size <= 28 ? 1.35 : size <= 64 ? 1.25 : 1.05);
  const resolvedAmplitude = amplitude ?? Math.max(1.8, Math.min(8, size * 0.095));
  const resolvedSpacing = lineSpacing ?? Math.max(1.5, Math.min(3.5, size * 0.065));

  const settings: Settings = {
    animation: active,
    level,
    direction,
    rate,
    lines: resolvedLines,
    lineWidth: resolvedLineWidth,
    amplitude: resolvedAmplitude,
    frequency,
    speed: speed ?? SPEEDS[active] ?? 0.35,
    duration: duration ?? DURATIONS[active],
    spread,
    lineSpacing: resolvedSpacing,
    size,
    color,
    minOpacity,
    paused,
  };

  return (
    <LoaderCanvas
      settings={settings}
      targets={targetsOf}
      settle={noiseSettle}
      scene={scene}
      label={label}
      decorative={decorative}
      {...rest}
    />
  );
}
