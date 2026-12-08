// Adapted from lokidotdev/oxyn-frontend (MIT)

import { colorTargets, rgb } from "./color";
import { easeInOut, easeInOutCubic, easeOut } from "./ease";
import { BLEND_SETTLE, FADE_SETTLE, SETTLE, START_SETTLE, STOP_SETTLE } from "./glide";
import type { Scene, Values } from "./loader-canvas";
import type { MixKey } from "./mix";

export type ArcAnimation =
  | "load"
  | "work"
  | "plan"
  | "assemble"
  | "process"
  | "run"
  | "think"
  | "search"
  | "write"
  | "parallel"
  | "transfer";

export const ARC_ANIMATIONS: readonly ArcAnimation[] = [
  "load",
  "work",
  "plan",
  "assemble",
  "process",
  "run",
  "think",
  "search",
  "write",
  "parallel",
  "transfer",
];

export interface ArcSettings {
  lines: number;
  cuts: number;
  cutSpacing: number;
  lineSpacing: number;
  lineWidth: number;
  speed: number;
  alternate: boolean;
  size: number;
  color: string;
  minOpacity: number;
  paused: boolean;
  active?: number | undefined;
  progress?: number | undefined;
}

export function arcTargets(s: ArcSettings) {
  return {
    ...colorTargets(s.color),
    lines: Math.min(6, Math.max(1, Math.round(s.lines))),
    cutSpacing: s.cutSpacing,
    lineSpacing: s.lineSpacing,
    lineWidth: s.lineWidth,
    speed: s.speed,
    direction: s.alternate ? -1 : 1,
    minOpacity: s.minOpacity,
    active: Math.min(6, Math.max(0, s.active ?? 6)),
    determinate: s.progress === undefined ? 0 : 1,
    progress: clamp01(s.progress ?? 0),
  };
}

export type ArcKey = keyof ReturnType<typeof arcTargets>;

const arcSettle: Partial<Record<ArcKey | "size", number>> = {
  red: FADE_SETTLE,
  green: FADE_SETTLE,
  blue: FADE_SETTLE,
  alpha: FADE_SETTLE,
  minOpacity: FADE_SETTLE,
  lines: FADE_SETTLE,
  cutSpacing: SETTLE,
  lineSpacing: SETTLE,
  lineWidth: SETTLE,
  size: SETTLE,
  speed: STOP_SETTLE,
  direction: START_SETTLE,
  active: STOP_SETTLE,
  determinate: SETTLE,
  progress: SETTLE,
};

export const arcMixSettle: Partial<Record<ArcKey | MixKey<ArcAnimation> | "size", number>> = {
  ...arcSettle,
  mix_load: BLEND_SETTLE,
  mix_work: BLEND_SETTLE,
  mix_plan: BLEND_SETTLE,
  mix_assemble: BLEND_SETTLE,
  mix_process: BLEND_SETTLE,
  mix_run: BLEND_SETTLE,
  mix_think: BLEND_SETTLE,
  mix_search: BLEND_SETTLE,
  mix_write: BLEND_SETTLE,
  mix_parallel: BLEND_SETTLE,
  mix_transfer: BLEND_SETTLE,
};

function arcCutsOf(s: ArcSettings) {
  return Math.min(8, Math.max(1, Math.round(s.cuts)));
}

export const arcShape = {
  key: (s: ArcSettings) => String(arcCutsOf(s)),
  build: arcCutsOf,
  settle: FADE_SETTLE,
};

export type ArcMotion = Record<ArcAnimation, number>;

const TAU = Math.PI * 2;
const PERIOD = 2;
const CHASE_MIN = 0.12;
const COMET_FADE = 0.88;
const UNLOCK_TRIES: readonly (readonly number[])[] = [
  [1, -1, 2, 1, -2],
  [-2, 1, 1, -1, 2],
  [1, 2, -1, 2, 1],
  [-1, -1, 2, -2, 1],
  [2, 1, -2, 1, -1],
  [-1, 2, 1, -1, -2],
];
const UNLOCK_AT = [0, 0.25, 0.5, 0.75, 1] as const;
const UNLOCK_ALIGN = 1.25;
const UNLOCK_RELEASE = 1.7;
const UNLOCK_TRY = 0.1;
const UNLOCK_SETTLE = 0.14;
const UNLOCK_STAGGER = 0.04;
const WRITE_RATE = 1.5;
const WRITE_DRAW = 0.2;
const WRITE_ERASE = 0.55;
const WRITE_STAGGER = 0.06;
const TASK_PACE = [1, 1.5, 0.5, 1, 1.5, 0.5] as const;
const TASK_BEAT = [2, 3, 4, 3, 2, 4] as const;
const TASK_SURGE = 0.6;
const TASK_DIM = 0.35;
const PROGRESS_TRACK = 0.22;
const PROGRESS_SWEEP = 0.4;
const PROGRESS_EMPTY = 0.5;

interface Pose {
  turn: number;
  len: number;
  dr: number;
  glow: number;
  tail: number;
  dim: number;
  litFrom: number;
  litTo: number;
}

function clamp01(t: number) {
  return Math.min(1, Math.max(0, t));
}

function frac(t: number) {
  return t - Math.floor(t);
}

function arcPart(
  ctx: CanvasRenderingContext2D,
  center: number,
  radius: number,
  from: number,
  len: number,
  at: number,
  span: number,
  inside: boolean,
) {
  const a = (((from - at) % TAU) + TAU) % TAU;
  const windows: readonly (readonly [number, number])[] = inside
    ? [
        [0, span],
        [TAU, TAU + span],
      ]
    : [
        [span, TAU],
        [TAU + span, 2 * TAU],
      ];
  for (const [lo, hi] of windows) {
    const s = Math.max(a, lo);
    const e = Math.min(a + len, hi);
    if (e <= s) continue;
    ctx.moveTo(center + Math.cos(at + s) * radius, center + Math.sin(at + s) * radius);
    ctx.arc(center, center, radius, at + s, at + e);
  }
}

function bump(t: number, width: number) {
  const u = frac(t) / width;
  return u < 1 ? 0.5 - 0.5 * Math.cos(TAU * u) : 0;
}

export function arcScene<S extends ArcSettings, K extends string>(
  motion: (v: Values<K | ArcKey>) => ArcMotion,
): Scene<S, K | ArcKey, number> {
  let turns = 0;
  const taskClocks = TASK_PACE.map(() => 0);
  const pose: Pose = { turn: 0, len: 0, dr: 0, glow: 0, tail: 0, dim: 0, litFrom: 0, litTo: 0 };
  const turnOf = ARC_ANIMATIONS.map(() => 0);
  const shifts: number[][] = [];
  const pivots: number[] = [];
  const weights: number[] = ARC_ANIMATIONS.map(() => 0);

  const steadyAt = (v: Values<K | ArcKey>) => {
    if (Math.abs(v.direction) !== 1) return false;
    const mix = motion(v);
    let on = 0;
    let full = false;
    for (const name of ARC_ANIMATIONS) {
      if (!(mix[name] > 0)) continue;
      on++;
      full = mix[name] === 1;
    }
    return on === 1 && full;
  };

  return {
    advance(dt, { v }) {
      turns += dt * v.speed * v.rate;
      const steady = steadyAt(v);
      if (steady) turns %= PERIOD;
      for (let j = 0; j < taskClocks.length; j++) {
        const nextClock = (taskClocks[j] ?? 0) + dt * v.speed * v.rate * (1 - clamp01(j + 1 - v.active));
        taskClocks[j] = steady ? nextClock % PERIOD : nextClock;
      }
    },
    draw(ctx, { v, size, layers }) {
      const lineWidth = Math.max(0, v.lineWidth);
      const spacing = Math.max(0, v.lineSpacing);
      const minOpacity = v.minOpacity;
      const count = Math.max(1, v.lines);
      const center = size / 2;
      const outer = Math.max(1, center - lineWidth);
      const color = rgb(v);

      const mix = motion(v);
      let sum = 0;
      let active = 0;
      for (let a = 0; a < ARC_ANIMATIONS.length; a++) {
        const animName = ARC_ANIMATIONS[a];
        const nextWeight = animName ? Math.max(0, mix[animName]) : 0;
        weights[a] = nextWeight;
        sum += nextWeight;
        if (nextWeight > (weights[active] ?? 0)) active = a;
      }
      const total = sum || 1;
      const steady = steadyAt(v);

      ctx.lineWidth = lineWidth;
      ctx.lineCap = "round";

      for (let l = 0; l < layers.length; l++) {
        const layer = layers[l];
        if (!layer) continue;
        const { shape: cuts, fade: layerFade } = layer;
        const newest = l === layers.length - 1;
        const segment = TAU / cuts;
        const cut = Math.min(segment, (Math.max(0, v.cutSpacing) * Math.PI) / 180);

        for (let j = 0; j < Math.ceil(count); j++) {
          const restRadius = outer - j * spacing;
          if (restRadius <= lineWidth / 2) break;
          const presence = Math.min(1, count - j);
          const k = Math.max(0, 1 - j / Math.max(1, count - 1));
          const spin = j % 2 === 0 ? 1 : v.direction;
          const cap = lineWidth / 2 / restRadius;
          const full = Math.max(0, segment - cut - 2 * cap);
          const closed = Math.max(0, segment - 2 * cap);
          const offset = j * (segment / 2) - Math.PI / 2;

          pose.turn =
            pose.len =
            pose.dr =
            pose.glow =
            pose.tail =
            pose.dim =
            pose.litFrom =
            pose.litTo =
              0;
          for (let a = 0; a < ARC_ANIMATIONS.length; a++) {
            const animName = ARC_ANIMATIONS[a];
            if (!animName) continue;
            const w = (weights[a] ?? 0) / total;
            let turn = turns * TAU;
            let len = full;
            let dr = 0;
            let glow = 0;
            let tail = 0;
            let dim = 0;
            let litFrom = 0;
            let litTo = 1;

            switch (animName) {
              case "work": {
                const x = turns * 2 - j * 0.08;
                const n = Math.floor(x);
                const u = x - n;
                const min = full * CHASE_MIN;
                const run = full - min;
                const head = min + run * easeInOutCubic(clamp01(u / 0.5));
                const back = run * easeInOutCubic(clamp01((u - 0.5) / 0.5));
                const drift = (segment - run) * u;
                len = head - back;
                turn = n * segment + drift + (head + back) / 2 - full / 2;
                break;
              }
              case "plan": {
                const x = turns * 2 - j * 0.12;
                const n = Math.floor(x);
                const move = clamp01((x - n) / 0.4);
                turn = (n + easeInOut(move)) * segment;
                glow = Math.sin(Math.PI * move);
                break;
              }
              case "assemble": {
                const g = bump(turns - j * 0.15, 0.5);
                turn = turns * TAU * 0.5;
                len = full + (closed - full) * g;
                glow = g;
                break;
              }
              case "process": {
                const pull = bump(turns - j * 0.12, 0.4);
                turn = turns * TAU * 0.5;
                dr = -Math.min(spacing * 0.6, restRadius * 0.5) * pull;
                glow = pull;
                break;
              }
              case "run": {
                turn = turns * TAU * 0.5 * (j + 1) - j * (segment / 2);
                break;
              }
              case "think":
                tail = 1;
                break;
              case "search": {
                const u = (((turns % PERIOD) + PERIOD) % PERIOD) - j * UNLOCK_STAGGER;
                const moves = UNLOCK_TRIES[j % UNLOCK_TRIES.length] ?? [];
                const moveSum = moves.reduce((acc, value) => acc + value, 0);
                const moveAt = (at: number, span: number) => clamp01((u - at) / span);
                let arcs = 0;
                let moving = 0;
                for (let i = 0; i < moves.length; i++) {
                  const m = moveAt(UNLOCK_AT[i] ?? 0, UNLOCK_TRY);
                  arcs += (moves[i] ?? 0) * easeInOut(m);
                  moving = Math.max(moving, Math.sin(Math.PI * m));
                }
                const align = moveAt(UNLOCK_ALIGN, UNLOCK_SETTLE);
                const release = moveAt(UNLOCK_RELEASE, UNLOCK_SETTLE);
                arcs += (-moveSum - j / 2) * easeInOut(align) + (j / 2) * easeInOut(release);
                turn = arcs * segment;
                glow = Math.max(moving * 0.5, easeInOut(align) * (1 - easeInOut(release)));
                break;
              }
              case "write": {
                const x = turns * WRITE_RATE - j * WRITE_STAGGER;
                const n = Math.floor(x);
                const u = x - n;
                const drawn = easeOut(clamp01(u / WRITE_DRAW));
                const erased = easeOut(clamp01((u - WRITE_ERASE) / WRITE_DRAW));
                const across = clamp01(
                  (u - WRITE_ERASE - WRITE_DRAW) / (1 - WRITE_ERASE - WRITE_DRAW),
                );
                len = full * (drawn - erased);
                turn =
                  n * segment - full / 2 + full * erased + len / 2 + (segment - full) * across;
                break;
              }
              case "parallel": {
                const c = taskClocks[j % taskClocks.length] ?? 0;
                const pace = TASK_PACE[j % TASK_PACE.length] ?? 1;
                const beat = (TAU * (TASK_BEAT[j % TASK_BEAT.length] ?? 2)) / PERIOD;
                const done = clamp01(j + 1 - v.active);
                turn = TAU * pace * (c + (TASK_SURGE / beat) * Math.sin(beat * c));
                len = full + (closed - full) * done;
                dim = done;
                break;
              }
              case "transfer": {
                if (j > 0) {
                  turn = turns * TAU * 0.5;
                  break;
                }
                turn = segment / 2;
                const u = frac(turns);
                const loopTo = easeInOut(clamp01(u / PROGRESS_SWEEP));
                const loopFrom = easeInOut(clamp01((u - PROGRESS_EMPTY) / PROGRESS_SWEEP));
                litFrom = (1 - v.determinate) * loopFrom;
                litTo = v.determinate * v.progress + (1 - v.determinate) * loopTo;
                break;
              }
              case "load":
                break;
            }

            turnOf[a] = turn;
            if (w <= 0) continue;
            pose.len += len * w;
            pose.dr += dr * w;
            pose.glow += glow * w;
            pose.tail += tail * w;
            pose.dim += dim * w;
            pose.litFrom += litFrom * w;
            pose.litTo += litTo * w;
          }

          let shift = shifts[j];
          if (!shift) {
            shift = ARC_ANIMATIONS.map(() => 0);
            shifts[j] = shift;
          }
          if (steady && newest) {
            const activeTurn = turnOf[active] ?? 0;
            for (let a = 0; a < ARC_ANIMATIONS.length; a++) {
              shift[a] = Math.round(((turnOf[a] ?? 0) - activeTurn) / segment);
            }
          }
          for (let a = 0; a < ARC_ANIMATIONS.length; a++) {
            const w = weights[a] ?? 0;
            if (w > 0) {
              pose.turn += ((turnOf[a] ?? 0) - (shift[a] ?? 0) * segment) * (w / total);
            }
          }
          if (steady && newest) pivots[j] = Math.round(pose.turn / (segment / 2));
          const pivot = (pivots[j] ?? 0) * (segment / 2);
          const rot = offset + spin * (pose.turn - pivot) + pivot;

          const radius = Math.max(lineWidth / 2, restRadius + pose.dr);
          const len = Math.max(0, Math.min(closed, pose.len));
          const rest = minOpacity + (1 - minOpacity) * k;
          const opacity =
            (rest + (1 - rest) * clamp01(pose.glow)) * (1 - TASK_DIM * clamp01(pose.dim));
          const alpha = v.alpha * layerFade * presence * opacity;

          const whole = len >= closed - 1e-4 && cut <= 1e-4;
          const start = rot - len / 2;
          const fade = COMET_FADE * clamp01(pose.tail) * Math.min(1, Math.abs(spin));

          if (fade > 1e-3 && !whole && len > 0 && typeof ctx.createConicGradient === "function") {
            const gradient = ctx.createConicGradient(start - cap, center, center);
            const lead = spin >= 0;
            const faint = `rgb(${v.red} ${v.green} ${v.blue} / ${1 - fade})`;
            const span = (len + 2 * cap) / segment;
            for (let i = 0; i < cuts; i++) {
              const from = i / cuts;
              const to = from + span / cuts;
              gradient.addColorStop(from, lead ? faint : color);
              gradient.addColorStop(Math.min(1, to), lead ? color : faint);
              if (to < 1) gradient.addColorStop(Math.min(1, to + 1e-4), faint);
            }
            ctx.strokeStyle = gradient;
          } else {
            ctx.strokeStyle = color;
          }

          const litAt = -Math.PI / 2 + clamp01(pose.litFrom) * TAU;
          const litSpan = clamp01(pose.litTo - clamp01(pose.litFrom)) * TAU;
          if (litSpan >= TAU - 1e-4) {
            ctx.globalAlpha = alpha;
            ctx.beginPath();
            if (whole) {
              ctx.arc(center, center, radius, 0, TAU);
            } else if (len > 0) {
              for (let i = 0; i < cuts; i++) {
                const from = start + i * segment;
                ctx.moveTo(center + Math.cos(from) * radius, center + Math.sin(from) * radius);
                ctx.arc(center, center, radius, from, from + len);
              }
            }
            ctx.stroke();
          } else if (len > 0) {
            for (const inside of [true, false]) {
              ctx.globalAlpha = inside ? alpha : alpha * PROGRESS_TRACK;
              ctx.beginPath();
              if (whole) {
                arcPart(ctx, center, radius, start, TAU, litAt, litSpan, inside);
              } else {
                for (let i = 0; i < cuts; i++) {
                  arcPart(ctx, center, radius, start + i * segment, len, litAt, litSpan, inside);
                }
              }
              ctx.stroke();
            }
          }
        }
      }
    },
  };
}
