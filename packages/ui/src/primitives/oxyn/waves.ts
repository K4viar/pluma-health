// Adapted from lokidotdev/oxyn-frontend (MIT)

import { colorTargets, rgb } from "./color";
import { easeInOut, easeOut } from "./ease";
import { FADE_SETTLE, SETTLE } from "./glide";
import type { Scene, Values } from "./loader-canvas";

export interface WaveSettings {
  bars: number;
  barWidth: number;
  gap: number;
  radius: number;
  minHeight: number;
  maxHeight: number;
  duration: number;
  stagger: number;
  size: number;
  color: string;
  minOpacity: number;
  paused: boolean;
  align?: WaveAlign | undefined;
  progress?: number | undefined;
  steps?: number | undefined;
  current?: number | undefined;
}

export type WaveAlign = "center" | "bottom";

export type WaveAnimation =
  | "think"
  | "idle"
  | "process"
  | "load"
  | "read"
  | "write"
  | "upload"
  | "edit"
  | "plan"
  | "reason"
  | "search"
  | "ping";

export const WAVE_ANIMATIONS: readonly WaveAnimation[] = [
  "think",
  "idle",
  "process",
  "load",
  "read",
  "write",
  "upload",
  "edit",
  "plan",
  "reason",
  "search",
  "ping",
];

export const WAVE_TIMING: Record<WaveAnimation, { duration: number; stagger: number }> = {
  think: { duration: 2.4, stagger: 0.3 },
  idle: { duration: 2.6, stagger: 0.08 },
  process: { duration: 1.2, stagger: 0.14 },
  load: { duration: 0.42, stagger: 0.1 },
  read: { duration: 0.36, stagger: 0.12 },
  write: { duration: 0.2, stagger: 0.07 },
  upload: { duration: 0.2, stagger: 0.07 },
  edit: { duration: 0.5, stagger: 0.06 },
  plan: { duration: 0.3, stagger: 0.09 },
  reason: { duration: 0.4, stagger: 0.1 },
  search: { duration: 0.3, stagger: 0.09 },
  ping: { duration: 0.3, stagger: 0.07 },
};

const WAVE_SPEND: Record<WaveAnimation, { grow: number; up: number }> = {
  think: { grow: 1, up: 0 },
  idle: { grow: 1, up: 0 },
  process: { grow: 1, up: 0 },
  load: { grow: 1, up: 0 },
  read: { grow: 0.35, up: 0 },
  write: { grow: 1, up: 0 },
  upload: { grow: 1, up: 1 },
  edit: { grow: 1, up: 0 },
  plan: { grow: 1, up: 0 },
  reason: { grow: 1, up: 0 },
  search: { grow: 1, up: 0 },
  ping: { grow: 1, up: 0 },
};

export function waveTargets(s: WaveSettings) {
  return {
    ...colorTargets(s.color),
    barWidth: s.barWidth,
    gap: s.gap,
    radius: s.radius,
    minHeight: s.minHeight,
    maxHeight: s.maxHeight,
    duration: s.duration,
    stagger: s.stagger,
    minOpacity: s.minOpacity,
    bottom: s.align === "bottom" ? 1 : 0,
    determinate: s.progress === undefined ? 0 : 1,
    progress: Math.min(1, Math.max(0, s.progress ?? 0)),
    steps: Math.min(8, Math.max(2, s.steps ?? 3)),
    current: Math.max(0, s.current ?? 1),
  };
}

export type WaveKey = keyof ReturnType<typeof waveTargets>;

const waveSettle: Partial<Record<WaveKey | "size", number>> = {
  red: FADE_SETTLE,
  green: FADE_SETTLE,
  blue: FADE_SETTLE,
  alpha: FADE_SETTLE,
  minOpacity: FADE_SETTLE,
  barWidth: SETTLE,
  gap: SETTLE,
  radius: SETTLE,
  minHeight: SETTLE,
  maxHeight: SETTLE,
  duration: SETTLE,
  stagger: SETTLE,
  bottom: SETTLE,
  determinate: SETTLE,
  progress: SETTLE,
  steps: SETTLE,
  current: SETTLE,
  size: SETTLE,
};

let waveBlend: Partial<Record<WaveKey | `mix_${WaveAnimation}` | "size", number>> | null = null;

export function waveBlendSettle(blend: number) {
  waveBlend ??= {
    ...waveSettle,
    mix_think: blend,
    mix_idle: blend,
    mix_process: blend,
    mix_load: blend,
    mix_read: blend,
    mix_write: blend,
    mix_upload: blend,
    mix_edit: blend,
    mix_plan: blend,
    mix_reason: blend,
    mix_search: blend,
    mix_ping: blend,
  };
  return waveBlend;
}

function waveCountOf(s: WaveSettings) {
  return Math.min(32, Math.max(3, Math.round(s.bars)));
}

export const waveShape = {
  key: (s: WaveSettings) => String(waveCountOf(s)),
  build: waveCountOf,
  settle: FADE_SETTLE,
};

export type WaveMix = Partial<Record<WaveAnimation, number>>;

const WAVE_TAU = Math.PI * 2;
const WAVE_POP_ATTACK = 0.2;
const WAVE_WRITE_BURST = 3;
const WAVE_WRITE_INK = 0.35;
const WAVE_EDIT_SPOTS = [0.3, 0.8, 0.1, 0.6, 0.95, 0.45] as const;
const WAVE_EDIT_REACH = 2;
const WAVE_EDIT_FALLOFF = 0.45;
const WAVE_SEEK_KEYS = [0, 0.42, 0.28, 0.72, 0.58, 1, 0.6, 0.74, 0.3, 0.44, 0] as const;
const WAVE_PLAN_DONE = 0.4;
const WAVE_IDLE_DEPTH = 0.22;

function waveClamp(t: number) {
  return Math.min(1, Math.max(0, t));
}

function waveSwell(local: number, duration: number) {
  return local >= 0 && local < duration ? 0.5 - 0.5 * Math.cos((WAVE_TAU * local) / duration) : 0;
}

function wavePop(u: number) {
  if (u < 0 || u >= 1) return 0;
  return u < WAVE_POP_ATTACK
    ? easeOut(u / WAVE_POP_ATTACK)
    : 1 - easeOut((u - WAVE_POP_ATTACK) / (1 - WAVE_POP_ATTACK));
}

function waveSeekLeg(j: number, bars: number, stagger: number) {
  const from = WAVE_SEEK_KEYS[j] ?? 0;
  const to = WAVE_SEEK_KEYS[j + 1] ?? 0;
  return Math.max(2 * stagger, Math.abs(to - from) * (bars - 1) * stagger);
}

interface WaveCycles {
  think: number;
  idle: number;
  process: number;
  load: number;
  read: number;
  write: number;
  upload: number;
  pulse: number;
  edit: number;
  plan: number;
  reason: number;
  seek: number;
  ping: number;
  writeBurst: number;
  writeWipe: number;
}

type WaveClock = Exclude<keyof WaveCycles, "writeBurst" | "writeWipe">;

const WAVE_CLOCKS: readonly WaveClock[] = [
  "think",
  "idle",
  "process",
  "load",
  "read",
  "write",
  "upload",
  "pulse",
  "edit",
  "plan",
  "reason",
  "seek",
  "ping",
];

function waveCyclesInto(out: WaveCycles, bars: number, v: Values<WaveKey>) {
  const stagger = Math.max(0.01, v.stagger);
  const duration = Math.max(0.05, v.duration);
  const sweep = (bars - 1) * stagger;
  let seek = 0;
  for (let j = 0; j < WAVE_SEEK_KEYS.length - 1; j++) seek += waveSeekLeg(j, bars, stagger);
  const pause = WAVE_WRITE_BURST * stagger;
  const burst = WAVE_WRITE_BURST * stagger + pause;
  const lastKey =
    Math.floor((bars - 1) / WAVE_WRITE_BURST) * burst + ((bars - 1) % WAVE_WRITE_BURST) * stagger;
  const wipe = lastKey + duration + pause;
  out.think = duration;
  out.idle = duration;
  out.process = duration;
  out.load = sweep + 2 * duration;
  out.read = sweep + duration + 3 * stagger;
  out.write = wipe + sweep / 2 + duration + pause;
  out.writeBurst = burst;
  out.writeWipe = wipe;
  out.upload = 2 * (sweep + 2 * duration);
  out.pulse = 4 * duration;
  out.edit = WAVE_EDIT_SPOTS.length * (duration + 2 * WAVE_EDIT_REACH * stagger);
  out.plan = (bars / Math.min(8, Math.max(2, v.steps))) * stagger + duration;
  out.reason = sweep + 2 * duration;
  out.seek = seek;
  out.ping = sweep + 6 * duration;
  return out;
}

export function waveScene<S extends WaveSettings, K extends string>(
  mix: (v: Values<K | WaveKey>) => WaveMix,
): Scene<S, K | WaveKey, number> {
  const phase: Record<WaveClock, number> = {
    think: 0,
    idle: 0,
    process: 0,
    load: 0,
    read: 0,
    write: 0,
    upload: 0,
    pulse: 0,
    edit: 0,
    plan: 0,
    reason: 0,
    seek: 0,
    ping: 0,
  };
  const cycles: WaveCycles = { ...phase, writeBurst: 0, writeWipe: 0 };
  const live: WaveAnimation[] = [];
  const liveWeight: number[] = [];

  return {
    advance(dt, { v, settings }) {
      waveCyclesInto(cycles, waveCountOf(settings), v);
      for (const k of WAVE_CLOCKS) phase[k] = (phase[k] + (dt * v.rate) / cycles[k]) % 1;
    },
    draw(ctx, { v, size, layers }) {
      const weights = mix(v);
      live.length = 0;
      liveWeight.length = 0;
      for (const name of WAVE_ANIMATIONS) {
        const w = weights[name] ?? 0;
        if (w <= 0) continue;
        live.push(name);
        liveWeight.push(w);
      }
      if (live.length === 0) return;
      const searching = (weights.search ?? 0) > 0;
      const mid = size / 2;
      const pad = Math.min(4, size * 0.12);
      const usable = Math.max(2, size - pad);
      const bottom = waveClamp(v.bottom);
      const stagger = Math.max(0.01, v.stagger);
      const minOpacity = v.minOpacity;
      const tallest = Math.min(Math.max(1, v.maxHeight), usable);
      const rest = Math.min(Math.max(1, v.minHeight), tallest);
      const range = tallest - rest;

      ctx.fillStyle = rgb(v);
      for (const { shape: bars, fade } of layers) {
        let width = Math.max(0.5, v.barWidth);
        let gap = Math.max(0, v.gap);
        const span = bars * width + (bars - 1) * gap;
        if (span > usable) {
          const fit = usable / span;
          width *= fit;
          gap *= fit;
        }
        const left = mid - (bars * width + (bars - 1) * gap) / 2;
        waveCyclesInto(cycles, bars, v);
        const duration = Math.max(0.05, v.duration);
        const last = bars - 1;
        const center = last / 2;

        const thinkT = phase.think;
        const idleTime = phase.idle * cycles.idle;
        const processT = phase.process;
        const loadTime = phase.load * cycles.load;
        const readTime = phase.read * cycles.read;
        const writeTime = phase.write * cycles.write;
        const uploadTime = phase.upload * cycles.upload;
        const drain = cycles.upload / 2;
        const pulse = waveSwell(phase.pulse * cycles.pulse, duration);
        const filled = waveClamp(v.progress) * bars;
        const editSlot = cycles.edit / WAVE_EDIT_SPOTS.length;
        const editTime = phase.edit * cycles.edit;
        const editTurn = Math.min(WAVE_EDIT_SPOTS.length - 1, Math.floor(editTime / editSlot));
        const editSpot = Math.round((WAVE_EDIT_SPOTS[editTurn] ?? 0.5) * last);
        const editLocal = editTime - editTurn * editSlot;
        const steps = Math.min(8, Math.max(2, v.steps));
        const planTime = phase.plan * cycles.plan;
        const reasonTime = phase.reason * cycles.reason;
        let seekLeft = phase.seek * cycles.seek;
        let seekHead = 0;
        if (searching) {
          for (let j = 0; j < WAVE_SEEK_KEYS.length - 1; j++) {
            const leg = waveSeekLeg(j, bars, stagger);
            if (seekLeft <= leg || j === WAVE_SEEK_KEYS.length - 2) {
              const u = waveClamp(seekLeft / leg);
              const startKey = WAVE_SEEK_KEYS[j] ?? 0;
              const endKey = WAVE_SEEK_KEYS[j + 1] ?? 0;
              seekHead = (startKey + (endKey - startKey) * easeInOut(u)) * last;
              break;
            }
            seekLeft -= leg;
          }
        }
        const seekWidth = Math.max(1, duration / stagger);
        const pingTime = phase.ping * cycles.ping;
        const half = center * stagger;
        const pingBack = half + 3 * duration;

        for (let i = 0; i < bars; i++) {
          const fromCenter = last > 0 ? Math.abs(i - center) / center : 0;
          let grow = 0;
          let up = 0;
          let glow = 0;
          let floor = 0;

          for (let idx = 0; idx < live.length; idx++) {
            const name = live[idx];
            const w = liveWeight[idx] ?? 0;
            if (!name || w <= 0) continue;
            let lift = 0;
            let light: number | undefined;
            switch (name) {
              case "think": {
                const o = (i * stagger) / duration;
                const w1 = 0.5 + 0.5 * Math.sin(WAVE_TAU * (thinkT + o));
                const w2 = 0.5 + 0.5 * Math.sin(WAVE_TAU * (2 * thinkT - 2.3 * o + 0.3));
                const w3 = 0.5 + 0.5 * Math.sin(WAVE_TAU * (3 * thinkT + 3.7 * o + 0.7));
                const taper = 0.55 + 0.45 * Math.cos((Math.PI / 2) * fromCenter);
                lift = taper * (0.1 + 0.9 * (0.5 * w1 + 0.3 * w2 + 0.2 * w3) ** 1.6);
                break;
              }
              case "idle": {
                const local =
                  (((idleTime - Math.abs(i - center) * stagger) % cycles.idle) + cycles.idle) %
                  cycles.idle;
                lift = WAVE_IDLE_DEPTH * (0.5 - 0.5 * Math.cos((WAVE_TAU * local) / cycles.idle));
                light = lift / WAVE_IDLE_DEPTH;
                break;
              }
              case "process":
                lift = 0.5 - 0.5 * Math.cos(WAVE_TAU * (processT - (i * stagger) / duration));
                break;
              case "load":
                lift = waveSwell(loadTime - i * stagger, duration);
                break;
              case "read":
                lift = waveSwell(readTime - i * stagger, duration);
                break;
              case "write": {
                const key =
                  writeTime -
                  (Math.floor(i / WAVE_WRITE_BURST) * cycles.writeBurst +
                    (i % WAVE_WRITE_BURST) * stagger);
                if (key < 0) break;
                const u = key / duration;
                const stroke =
                  u < WAVE_POP_ATTACK
                    ? easeOut(u / WAVE_POP_ATTACK)
                    : 1 -
                      (1 - WAVE_WRITE_INK) *
                        easeOut(waveClamp((u - WAVE_POP_ATTACK) / (1 - WAVE_POP_ATTACK)));
                lift =
                  stroke *
                  (1 -
                    easeOut(
                      waveClamp((writeTime - cycles.writeWipe - (i * stagger) / 2) / duration),
                    ));
                break;
              }
              case "upload": {
                const part = waveClamp(filled - i);
                const leading = i === Math.floor(filled) ? (1 - part) * pulse : 0;
                const loop =
                  easeOut(waveClamp((uploadTime - i * stagger) / duration)) *
                  (1 - easeOut(waveClamp((uploadTime - drain - i * stagger) / duration)));
                lift = v.determinate * (part + leading) + (1 - v.determinate) * loop;
                break;
              }
              case "edit": {
                const d = Math.abs(i - editSpot);
                if (d > WAVE_EDIT_REACH) break;
                lift = WAVE_EDIT_FALLOFF ** d * wavePop((editLocal - d * stagger) / duration);
                break;
              }
              case "plan": {
                const at = (i * steps) / bars;
                const own = Math.floor(at);
                const into = (at - own) * (bars / steps) * stagger;
                const done = waveClamp(v.current - own);
                const running = waveClamp(1 - Math.abs(v.current - own));
                const sweep = running * waveSwell(planTime - into, duration);
                lift = done * WAVE_PLAN_DONE + sweep;
                light = done + sweep;
                break;
              }
              case "reason": {
                const leftWave = waveSwell(reasonTime - i * stagger, duration);
                const rightWave = waveSwell(reasonTime - (last - i) * stagger, duration);
                lift = 1 - (1 - leftWave) * (1 - rightWave);
                break;
              }
              case "search": {
                const d = i - seekHead;
                lift =
                  Math.abs(d) < seekWidth / 2
                    ? 0.5 + 0.5 * Math.cos((WAVE_TAU * d) / seekWidth)
                    : 0;
                break;
              }
              case "ping": {
                const out = Math.abs(i - center) * stagger;
                lift = Math.max(
                  waveSwell(pingTime - out, duration),
                  waveSwell(pingTime - pingBack - (half - out), duration),
                );
                break;
              }
            }
            const spend = WAVE_SPEND[name];
            grow += w * lift * spend.grow * (1 - spend.up);
            up += w * lift * spend.grow * spend.up;
            floor += w * spend.up;
            glow += w * (light ?? lift);
          }

          const height = rest + range * (grow + up);
          const centered = Math.max(
            0.5,
            mid - (rest + range * grow) / 2 + (range / 2) * waveClamp(floor) - range * up,
          );
          const floored = mid + tallest / 2 - height;
          const top = centered * (1 - bottom) + floored * bottom;
          const corner = Math.min(Math.max(0, v.radius), width / 2, height / 2);

          ctx.globalAlpha = v.alpha * fade * (minOpacity + (1 - minOpacity) * waveClamp(glow));
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(left + i * (width + gap), top, width, height, corner);
          } else {
            ctx.rect(left + i * (width + gap), top, width, height);
          }
          ctx.fill();
        }
      }
    },
  };
}
