// Adapted from lokidotdev/oxyn-frontend (MIT)

import { colorTargets, rgb } from "./color";
import { easeInOut, easeInOutCubic, easeOut } from "./ease";
import { BLEND_SETTLE, FADE_SETTLE } from "./glide";
import type { Scene, Values } from "./loader-canvas";
import type { MixKey } from "./mix";

export type NoiseAnimation =
  | "think"
  | "respond"
  | "listen"
  | "ponder"
  | "decide"
  | "voice"
  | "transfer"
  | "stream"
  | "analyze"
  | "search";

export const NOISE_ANIMATIONS: readonly NoiseAnimation[] = [
  "think",
  "respond",
  "listen",
  "ponder",
  "decide",
  "voice",
  "transfer",
  "stream",
  "analyze",
  "search",
];

export interface NoiseSettings {
  level?: number | undefined;
  direction?: "out" | "in" | undefined;
  rate?: number | undefined;
  duration?: number | undefined;
  lines: number;
  lineWidth: number;
  amplitude: number;
  frequency: number;
  speed: number;
  spread: number;
  lineSpacing: number;
  size: number;
  color: string;
  minOpacity: number;
  paused: boolean;
}

export function noiseTargets(s: NoiseSettings) {
  return {
    ...colorTargets(s.color),
    lines: Math.min(5, Math.max(1, Math.round(s.lines))),
    lineWidth: s.lineWidth,
    amplitude: s.amplitude,
    frequency: s.frequency,
    speed: s.speed,
    duration: Math.max(0.1, s.duration ?? NOISE_DURATION),
    spread: s.spread,
    lineSpacing: s.lineSpacing,
    minOpacity: s.minOpacity,
    level: Math.min(1, Math.max(0, s.level ?? 0.5)),
    inward: s.direction === "in" ? 1 : 0,
    tokens: Math.max(0, s.rate ?? 6),
  };
}

export type NoiseKey = keyof ReturnType<typeof noiseTargets>;

export const noiseSettle: Partial<Record<NoiseKey | MixKey<NoiseAnimation>, number>> = {
  red: FADE_SETTLE,
  green: FADE_SETTLE,
  blue: FADE_SETTLE,
  alpha: FADE_SETTLE,
  minOpacity: FADE_SETTLE,
  level: FADE_SETTLE,
  inward: BLEND_SETTLE,
  mix_think: BLEND_SETTLE,
  mix_respond: BLEND_SETTLE,
  mix_listen: BLEND_SETTLE,
  mix_ponder: BLEND_SETTLE,
  mix_decide: BLEND_SETTLE,
  mix_voice: BLEND_SETTLE,
  mix_transfer: BLEND_SETTLE,
  mix_stream: BLEND_SETTLE,
  mix_analyze: BLEND_SETTLE,
  mix_search: BLEND_SETTLE,
};

export type NoiseMotion = Record<NoiseAnimation, number>;

const NOISE_GAIN = 2.2;
const TAU = Math.PI * 2;
const NOISE_DURATION = 4;
const SWIRL_LAG = 0.2;
const FLOW_START = 0.12;
const FLOW_FADE_IN = 0.2;
const FLOW_FADE_OUT = 0.35;
const STREAM_GAPS = [0.35, 0.5, 0.3, 2.4, 0.9, 0.4, 0.45, 3.2, 1, 0.35, 1.7, 0.45] as const;
const STREAM_PUSH = 0.36;
const STREAM_STEP = 0.1;
const STREAM_RISE = 0.3;
const FOCUS_REACH = 2;
const FOCUS_PULL = 0.6;
const SCATTER_GROW = 0.35;
const SCATTER_HOLD = 0.2;
const SCATTER_CALM = 0.3;

const perm = (() => {
  const p = Array.from({ length: 256 }, (_, i) => i);
  let s = 1337;
  for (let i = 255; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    const pi = p[i] ?? 0;
    const pj = p[j] ?? 0;
    p[i] = pj;
    p[j] = pi;
  }
  return Uint8Array.from({ length: 512 }, (_, i) => p[i & 255] ?? 0);
})();

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function grad(hash: number, x: number, y: number, z: number): number {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
}

function permAt(index: number): number {
  return perm[index] ?? 0;
}

function noise3(x: number, y: number, z: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const fz = Math.floor(z);
  const X = fx & 255;
  const Y = fy & 255;
  const Z = fz & 255;
  x -= fx;
  y -= fy;
  z -= fz;
  const u = fade(x);
  const v = fade(y);
  const w = fade(z);
  const A = permAt(X) + Y;
  const AA = permAt(A) + Z;
  const AB = permAt(A + 1) + Z;
  const B = permAt(X + 1) + Y;
  const BA = permAt(B) + Z;
  const BB = permAt(B + 1) + Z;
  return lerp(
    lerp(
      lerp(grad(permAt(AA), x, y, z), grad(permAt(BA), x - 1, y, z), u),
      lerp(grad(permAt(AB), x, y - 1, z), grad(permAt(BB), x - 1, y - 1, z), u),
      v,
    ),
    lerp(
      lerp(grad(permAt(AA + 1), x, y, z - 1), grad(permAt(BA + 1), x - 1, y, z - 1), u),
      lerp(grad(permAt(AB + 1), x, y - 1, z - 1), grad(permAt(BB + 1), x - 1, y - 1, z - 1), u),
      v,
    ),
    w,
  );
}

const NOISE_CIRCLES = new Map<number, { cos: Float64Array; sin: Float64Array }>();

function noiseCircle(samples: number) {
  let circle = NOISE_CIRCLES.get(samples);
  if (!circle) {
    circle = { cos: new Float64Array(samples), sin: new Float64Array(samples) };
    for (let i = 0; i < samples; i++) {
      const a = (i / samples) * TAU;
      circle.cos[i] = Math.cos(a);
      circle.sin[i] = Math.sin(a);
    }
    NOISE_CIRCLES.set(samples, circle);
  }
  return circle;
}

function bump(t: number, width: number): number {
  const u = (t - Math.floor(t)) / width;
  return u < 1 ? 0.5 - 0.5 * Math.cos(TAU * u) : 0;
}

interface Pose {
  spacing: number;
  z: number;
  wobble: number;
  turn: number;
  push: number;
  glow: number;
  rest: number;
  fade: number;
  detail: number;
}

export function noiseScene<S extends NoiseSettings, K extends string>(
  motion: (v: Values<K | NoiseKey>) => NoiseMotion,
): Scene<S, K | NoiseKey, never> {
  let time = 0;
  let loop = 0;
  let sent = 0;
  let clock = 0;
  const tokens: number[] = [];
  let xs = new Float32Array(0);
  let ys = new Float32Array(0);
  let rs = new Float32Array(0);
  const pose: Pose = {
    spacing: 1,
    z: 0,
    wobble: 1,
    turn: 0,
    push: 0,
    glow: 0,
    rest: 1,
    fade: 1,
    detail: 1,
  };
  const weights = new Float64Array(NOISE_ANIMATIONS.length);

  return {
    advance(dt, { v }) {
      time += dt * v.speed * v.rate;
      loop += (dt * v.rate) / v.duration;
      clock += dt * v.rate;
      let gap = dt * v.rate * v.tokens;
      while (gap > 0) {
        const index = Math.floor(sent) % STREAM_GAPS.length;
        const streamGap = STREAM_GAPS[index] ?? 1;
        const left = (Math.floor(sent) + 1 - sent) * streamGap;
        if (gap < left) {
          sent += gap / streamGap;
          break;
        }
        gap -= left;
        sent = Math.floor(sent) + 1;
        tokens.push(clock);
      }
      while (tokens.length > 0 && clock - (tokens[0] ?? 0) > STREAM_PUSH + 5 * STREAM_STEP) {
        tokens.shift();
      }
    },
    draw(ctx, { v, size }) {
      const lineWidth = Math.max(0, v.lineWidth);
      const amplitude = Math.max(0, v.amplitude);
      const frequency = v.frequency;
      const spread = v.spread;
      const minOpacity = v.minOpacity;
      const count = Math.max(1, v.lines);
      const rings = Math.ceil(count);
      const center = size / 2;
      const outer = Math.max(1, center - amplitude - lineWidth);
      const spacing = Math.max(0, v.lineSpacing);
      const samples = Math.max(64, Math.ceil((2 * Math.PI * center) / 3));
      if (xs.length < samples) {
        xs = new Float32Array(samples);
        ys = new Float32Array(samples);
        rs = new Float32Array(samples);
      }

      const mix = motion(v);
      let sum = 0;
      for (let a = 0; a < NOISE_ANIMATIONS.length; a++) {
        const animName = NOISE_ANIMATIONS[a];
        const weight = animName ? Math.max(0, mix[animName]) : 0;
        weights[a] = weight;
        sum += weight;
      }
      const total = sum || 1;
      const { cos, sin } = noiseCircle(samples);

      ctx.strokeStyle = rgb(v);
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = "round";

      for (let j = 0; j < rings; j++) {
        const presence = Math.min(1, count - j);
        const k = Math.max(0, 1 - j / Math.max(1, count - 1));
        const base = Math.max(1, outer - j * spacing);
        const swing = amplitude * (base / outer);
        const z = time - j * spread;
        const rest = minOpacity + (1 - minOpacity) * k;
        let opacity = 0;
        rs.fill(0, 0, samples);

        for (let a = 0; a < NOISE_ANIMATIONS.length; a++) {
          const w = (weights[a] ?? 0) / total;
          if (w <= 0) continue;
          const animName = NOISE_ANIMATIONS[a];
          if (!animName) continue;
          pose.spacing = 1;
          pose.z = z;
          pose.wobble = 1;
          pose.turn = 0;
          pose.push = 0;
          pose.glow = 0;
          pose.rest = rest;
          pose.fade = 1;
          pose.detail = 1;

          switch (animName) {
            case "respond": {
              const pushed = bump(loop - (rings - 1 - j) * 0.12, 0.4);
              pose.wobble = 0.35;
              pose.push = amplitude * 0.65 * pushed;
              pose.glow = pushed;
              break;
            }
            case "listen":
              pose.wobble = 0.08 + 0.92 * (0.5 - 0.5 * Math.cos(TAU * (loop - j * 0.05)));
              break;
            case "ponder":
              pose.z = time * 0.4 - j * spread;
              pose.turn = loop * TAU - j * SWIRL_LAG * (0.5 - 0.5 * Math.cos(loop * Math.PI));
              break;
            case "decide": {
              const wave = 0.5 - 0.5 * Math.cos(TAU * (loop - j * 0.04));
              const closed = easeInOutCubic(Math.min(1, Math.max(0, (wave - 0.15) / 0.7)));
              pose.spacing = 1 - closed;
              pose.z = time - j * spread * (1 - closed);
              pose.glow = closed * 0.5;
              break;
            }
            case "voice":
              pose.wobble = v.level;
              break;
            case "transfer": {
              const trip = loop + (rings - 1 - j) / rings;
              const along = trip - Math.floor(trip);
              const out = along + (1 - 2 * along) * v.inward;
              const target = outer * (FLOW_START + (1 - FLOW_START) * out);
              pose.push = target - Math.max(1, outer - j * spacing);
              pose.wobble = out;
              pose.rest = minOpacity + (1 - minOpacity) * out;
              const appear = easeOut(Math.min(1, along / FLOW_FADE_IN));
              const leave = 1 - easeOut(Math.max(0, (along - (1 - FLOW_FADE_OUT)) / FLOW_FADE_OUT));
              pose.fade = appear * leave;
              break;
            }
            case "stream": {
              let still = 1;
              for (const sentAt of tokens) {
                const u = (clock - sentAt - (rings - 1 - j) * STREAM_STEP) / STREAM_PUSH;
                if (u <= 0 || u >= 1) continue;
                const kick =
                  u < STREAM_RISE
                    ? easeOut(u / STREAM_RISE)
                    : 1 - easeOut((u - STREAM_RISE) / (1 - STREAM_RISE));
                still *= 1 - kick * 0.6;
              }
              const pushed = 1 - still;
              pose.wobble = 0.35;
              pose.push = amplitude * 0.5 * pushed;
              pose.glow = pushed;
              break;
            }
            case "analyze": {
              const leg = loop;
              const there = 1 - Math.abs(1 - 2 * (leg - Math.floor(leg)));
              const at = easeInOutCubic(there) * (rings - 1);
              const near = Math.max(0, 1 - Math.abs(rings - 1 - j - at) / FOCUS_REACH);
              const lens = 0.5 - 0.5 * Math.cos(Math.PI * near);
              const focused = rings - 1 - at;
              const pull = lens * FOCUS_PULL;
              pose.push = (j - focused) * spacing * pull;
              pose.z = time - (j + (focused - j) * pull) * spread;
              pose.wobble = 1 - 0.75 * lens;
              pose.glow = lens * 0.8;
              break;
            }
            case "search": {
              const u = loop - (rings - 1 - j) * 0.1;
              const phase = u - Math.floor(u);
              const calmFrom = SCATTER_GROW + SCATTER_HOLD;
              const wild =
                phase < SCATTER_GROW
                  ? easeInOut(phase / SCATTER_GROW)
                  : phase < calmFrom
                    ? 1
                    : 1 - easeInOut(Math.min(1, (phase - calmFrom) / SCATTER_CALM));
              pose.z = time * 2 - j * spread;
              pose.wobble = 0.15 + 0.85 * wild;
              pose.detail = 1 + 0.9 * wild;
              pose.glow = wild * 0.3;
              break;
            }
            case "think":
              break;
          }

          const r0 = Math.max(1, outer - j * spacing * pose.spacing) + pose.push;
          const amp = swing * pose.wobble;
          if (amp > 0) {
            const f = frequency * pose.detail;
            const pz = pose.z;
            if (pose.turn === 0) {
              for (let i = 0; i < samples; i++) {
                const ci = cos[i] ?? 0;
                const si = sin[i] ?? 0;
                const current = rs[i] ?? 0;
                rs[i] =
                  current + (r0 + Math.tanh(noise3(ci * f, si * f, pz) * NOISE_GAIN) * amp) * w;
              }
            } else {
              const ct = Math.cos(pose.turn);
              const st = Math.sin(pose.turn);
              for (let i = 0; i < samples; i++) {
                const ci = cos[i] ?? 0;
                const si = sin[i] ?? 0;
                const c = ci * ct + si * st;
                const s = si * ct - ci * st;
                const current = rs[i] ?? 0;
                rs[i] = current + (r0 + Math.tanh(noise3(c * f, s * f, pz) * NOISE_GAIN) * amp) * w;
              }
            }
          } else {
            for (let i = 0; i < samples; i++) {
              rs[i] = (rs[i] ?? 0) + r0 * w;
            }
          }
          opacity += w * pose.fade * (pose.rest + (1 - pose.rest) * Math.min(1, pose.glow));
        }

        for (let i = 0; i < samples; i++) {
          const r = rs[i] ?? 0;
          xs[i] = center + (cos[i] ?? 0) * r;
          ys[i] = center + (sin[i] ?? 0) * r;
        }

        ctx.globalAlpha = v.alpha * presence * opacity;
        ctx.beginPath();
        const end = samples - 1;
        const xEnd = xs[end] ?? center;
        const yEnd = ys[end] ?? center;
        const x0 = xs[0] ?? center;
        const y0 = ys[0] ?? center;
        ctx.moveTo((xEnd + x0) / 2, (yEnd + y0) / 2);
        for (let i = 0; i < samples; i++) {
          const n = (i + 1) % samples;
          const xi = xs[i] ?? center;
          const yi = ys[i] ?? center;
          const xn = xs[n] ?? center;
          const yn = ys[n] ?? center;
          ctx.quadraticCurveTo(xi, yi, (xi + xn) / 2, (yi + yn) / 2);
        }
        ctx.closePath();
        ctx.stroke();
      }
    },
  };
}
