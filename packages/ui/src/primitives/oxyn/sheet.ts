// Adapted from lokidotdev/oxyn-frontend (MIT)

import { colorTargets, rgb } from "./color";
import { BLEND_SETTLE, FADE_SETTLE } from "./glide";
import type { Frame, Scene, Values } from "./loader-canvas";
import type { MixKey } from "./mix";

export type SheetLayout = "square" | "circle";

export interface SheetDot {
  u: number;
  v: number;
  d: number;
  row: number;
  col: number;
  rows: number;
}

export interface SheetSettings {
  dotShape: "round" | "square";
  dotSize: number;
  scale: number;
  density: number;
  size: number;
  color: string;
  minOpacity: number;
  paused: boolean;
}

function buildSheet(layout: SheetLayout, n: number): SheetDot[] {
  const dots: SheetDot[] = [];

  if (layout === "circle") {
    const rings = Math.max(1, Math.round((n - 1) / 2));
    dots.push({ u: 0, v: 0, d: 0, row: 0, col: 0, rows: rings + 1 });
    for (let k = 1; k <= rings; k++) {
      const r = k / rings;
      const count = Math.round(2 * Math.PI * k);
      for (let j = 0; j < count; j++) {
        const a = (j / count) * Math.PI * 2 - Math.PI / 2;
        dots.push({
          u: Math.cos(a) * r,
          v: Math.sin(a) * r,
          d: r,
          row: k,
          col: j / count,
          rows: rings + 1,
        });
      }
    }
    return dots;
  }

  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const u = (col / (n - 1)) * 2 - 1;
      const v = (row / (n - 1)) * 2 - 1;
      dots.push({ u, v, d: Math.max(Math.abs(u), Math.abs(v)), row, col: col / n, rows: n });
    }
  }
  return dots;
}

function fillDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, round: number) {
  if (round >= 1) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  } else if (round <= 0 || typeof ctx.roundRect !== "function") {
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  } else {
    ctx.beginPath();
    ctx.roundRect(x - r, y - r, r * 2, r * 2, r * round);
    ctx.fill();
  }
}

export function sheetTargets(s: SheetSettings) {
  return {
    ...colorTargets(s.color),
    dotSize: s.dotSize,
    scale: s.scale,
    minOpacity: s.minOpacity,
    round: s.dotShape === "round" ? 1 : 0,
  };
}

export type SheetKey = keyof ReturnType<typeof sheetTargets>;

export const sheetSettle = {
  red: FADE_SETTLE,
  green: FADE_SETTLE,
  blue: FADE_SETTLE,
  alpha: FADE_SETTLE,
  minOpacity: FADE_SETTLE,
  round: BLEND_SETTLE,
  inward: BLEND_SETTLE,
  leftward: BLEND_SETTLE,
  mix_think: BLEND_SETTLE,
  mix_idle: BLEND_SETTLE,
  mix_process: BLEND_SETTLE,
  mix_load: BLEND_SETTLE,
  mix_read: BLEND_SETTLE,
  mix_edit: BLEND_SETTLE,
  mix_ping: BLEND_SETTLE,
  mix_stream: BLEND_SETTLE,
  mix_plan: BLEND_SETTLE,
  mix_upload: BLEND_SETTLE,
  mix_await: BLEND_SETTLE,
  mix_search: BLEND_SETTLE,
};

function sheetRows(s: SheetSettings): number {
  return Math.max(3, Math.round(s.density));
}

export function sheetShape(layout: SheetLayout) {
  return {
    key: (s: SheetSettings) => String(sheetRows(s)),
    build: (s: SheetSettings) => buildSheet(layout, sheetRows(s)),
  };
}

export interface SheetMotion<K extends string> {
  cycle(v: Values<K | SheetKey>): number;
  swell(t: number, v: Values<K | SheetKey>): (dot: SheetDot) => number;
}

function sheetClock<K extends string>(motion: SheetMotion<K>) {
  let phase = 0;
  return {
    advance(dt: number, v: Values<K | SheetKey>) {
      phase = (phase + (dt * v.rate) / motion.cycle(v)) % 1;
    },
    swellOf(v: Values<K | SheetKey>) {
      return motion.swell(phase * motion.cycle(v), v);
    },
  };
}

function drawSheet(
  ctx: CanvasRenderingContext2D,
  { v, layers, size }: Frame<SheetSettings, SheetKey, SheetDot[]>,
  swellOf: (dot: SheetDot) => number,
) {
  const dotSize = Math.max(0, v.dotSize);
  const scale = v.scale;
  const minOpacity = v.minOpacity;
  const round = v.round;
  const center = size / 2;
  const reach = center - (dotSize * Math.max(1, scale)) / 2;

  ctx.fillStyle = rgb(v);
  for (const { shape, fade } of layers) {
    const alpha = v.alpha * fade;
    for (const dot of shape) {
      const s = swellOf(dot);
      const r = (dotSize / 2) * (1 + (scale - 1) * s);
      ctx.globalAlpha = alpha * (minOpacity + (1 - minOpacity) * s);
      fillDot(ctx, center + dot.u * reach, center + dot.v * reach, r, round);
    }
  }
}

export function sheetMixScene<A extends string, K extends string>(
  motions: readonly { key: MixKey<A>; motion: SheetMotion<K> }[],
): Scene<SheetSettings, K | SheetKey | MixKey<A>, SheetDot[]> {
  const live = motions.map(({ key, motion }) => ({
    key,
    clock: sheetClock(motion),
  }));
  const weights: number[] = [];
  const swells: ((dot: SheetDot) => number)[] = [];
  const blended = (dot: SheetDot) => {
    let s = 0;
    for (let p = 0; p < swells.length; p++) {
      const weight = weights[p] ?? 0;
      const swell = swells[p];
      if (swell) s += weight * swell(dot);
    }
    return s;
  };
  return {
    advance(dt, { v }) {
      for (const { key, clock } of live) if (v[key] > 0) clock.advance(dt, v);
    },
    draw(ctx, frame) {
      const { v } = frame;
      weights.length = 0;
      swells.length = 0;
      for (const { key, clock } of live) {
        if (!(v[key] > 0)) continue;
        weights.push(v[key]);
        swells.push(clock.swellOf(v));
      }
      drawSheet(ctx, frame, blended);
    },
  };
}
