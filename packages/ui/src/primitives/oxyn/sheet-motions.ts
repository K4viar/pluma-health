// Adapted from lokidotdev/oxyn-frontend (MIT)

import { easeInOut, easeOut } from "./ease";
import type { SheetMotion } from "./sheet";

export interface ThinkSettings {
  duration: number;
  gap: number;
  ringWidth: number;
  direction: "out" | "in";
}

export const thinkMotion = {
  targets: (s: ThinkSettings) => ({
    duration: s.duration,
    gap: s.gap,
    ringWidth: s.ringWidth,
    inward: s.direction === "in" ? 1 : 0,
  }),
  cycle: (v) => Math.max(0.05, v.duration) + Math.max(0, v.gap),
  swell: (t, v) => {
    const turn = Math.max(0.05, v.duration);
    const width = Math.max(0.05, v.ringWidth);
    const inward = v.inward;
    const ring = t < turn ? -width + (t / turn) * (1 + 2 * width) : Infinity;
    return ({ d }) => {
      const distance = d + (1 - 2 * d) * inward;
      const x = Math.abs(distance - ring) / width;
      return x < 1 ? 0.5 + 0.5 * Math.cos(Math.PI * x) : 0;
    };
  },
} satisfies SheetMotion<"duration" | "gap" | "ringWidth" | "inward"> & { targets: unknown };

export const loadMotion = {
  targets: thinkMotion.targets,
  cycle: (v) => 2 * Math.max(0.05, v.duration) + Math.max(0, v.gap),
  swell: (t, v) => {
    const turn = Math.max(0.05, v.duration);
    const width = Math.max(0.05, v.ringWidth);
    const inward = v.inward;
    const emptying = t >= turn;
    const local = emptying ? t - turn : t;
    const front = local < turn ? -width + (local / turn) * (1 + 2 * width) : -Infinity;
    return ({ d }) => {
      if (front === -Infinity) return 0;
      const distance = d + (1 - 2 * d) * inward;
      const x = Math.min(1, Math.max(0, (front - distance) / width + 0.5));
      const passed = easeInOut(x);
      return emptying ? 1 - passed : passed;
    };
  },
} satisfies SheetMotion<"duration" | "gap" | "ringWidth" | "inward"> & { targets: unknown };

export interface IdleSettings {
  duration: number;
  gap: number;
  ripple: number;
}

export const idleMotion = {
  targets(s: IdleSettings) {
    return { duration: s.duration, gap: s.gap, ripple: s.ripple };
  },
  cycle: (v) => Math.max(0.05, v.duration) + Math.max(0, v.gap) + Math.max(0, v.ripple),
  swell: (t, v) => {
    const breath = Math.max(0.05, v.duration);
    const ripple = Math.max(0, v.ripple);
    const cycle = breath + Math.max(0, v.gap) + ripple;
    return ({ d }) => {
      const local = (((t - d * ripple) % cycle) + cycle) % cycle;
      return local < breath ? 0.5 - 0.5 * Math.cos((2 * Math.PI * local) / breath) : 0;
    };
  },
} satisfies SheetMotion<"duration" | "gap" | "ripple"> & { targets: unknown };

export interface ProcessSettings {
  duration: number;
  gap: number;
  spread: number;
  direction: "right" | "left";
}

export const processMotion = {
  targets(s: ProcessSettings) {
    return {
      duration: s.duration,
      gap: s.gap,
      spread: s.spread,
      leftward: s.direction === "left" ? 1 : 0,
    };
  },
  cycle: (v) => Math.max(0.05, v.duration) + Math.max(0, v.gap) + Math.max(0, v.spread),
  swell: (t, v) => {
    const breath = Math.max(0.05, v.duration);
    const lag = Math.max(0, v.spread);
    const cycle = breath + Math.max(0, v.gap) + lag;
    const leftward = v.leftward;
    return ({ u }) => {
      const across = (u + 1) / 2 - u * leftward;
      const local = (((t - across * lag) % cycle) + cycle) % cycle;
      return local < breath ? 0.5 - 0.5 * Math.cos((2 * Math.PI * local) / breath) : 0;
    };
  },
} satisfies SheetMotion<"duration" | "gap" | "spread" | "leftward"> & { targets: unknown };

function bump(x: number): number {
  return Math.abs(x) < 1 ? 0.5 + 0.5 * Math.cos(Math.PI * x) : 0;
}

export interface ReadSettings {
  duration: number;
  gap: number;
  trail: number;
}

const READ_RISE = 0.2;

export const readMotion = {
  targets(s: ReadSettings) {
    return { duration: s.duration, gap: s.gap, trail: s.trail };
  },
  cycle: (v) => Math.max(0.05, v.duration) + Math.max(0, v.gap),
  swell: (t, v) => {
    const duration = Math.max(0.05, v.duration);
    const trail = Math.max(READ_RISE * 2, v.trail);
    return ({ row, col, rows }) => {
      if (t >= duration) return 0;
      const head = (t / duration) * (rows + trail);
      const age = head - (row + col);
      if (age < 0 || age >= trail) return 0;
      if (age < READ_RISE) return easeOut(age / READ_RISE);
      return bump((age - READ_RISE) / (trail - READ_RISE));
    };
  },
} satisfies SheetMotion<"duration" | "gap" | "trail"> & { targets: unknown };

export interface EditSettings {
  duration: number;
  gap: number;
}

const EDIT_HUNKS = [
  { at: 0.25, size: 3 },
  { at: 0.75, size: 2 },
  { at: 0, size: 2 },
  { at: 0.55, size: 3 },
] as const;
const EDIT_WRITE = 0.55;
const EDIT_HOLD = 0.82;
const EDIT_GROW = 0.18;

export const editMotion = {
  targets(s: EditSettings) {
    return { duration: s.duration, gap: s.gap };
  },
  cycle: (v) => EDIT_HUNKS.length * (Math.max(0.2, v.duration) + Math.max(0, v.gap)),
  swell: (t, v) => {
    const duration = Math.max(0.2, v.duration);
    const slot = duration + Math.max(0, v.gap);
    const hunk = EDIT_HUNKS[Math.min(EDIT_HUNKS.length - 1, Math.floor(t / slot))] ?? EDIT_HUNKS[0];
    const local = t - Math.floor(t / slot) * slot;
    const write = duration * EDIT_WRITE;
    const hold = duration * EDIT_HOLD;
    return ({ row, col, rows }) => {
      if (local >= duration) return 0;
      const size = Math.min(hunk.size, rows);
      const start = Math.round(hunk.at * (rows - size));
      const step = row - start + col;
      if (step < 0 || step >= size) return 0;
      const typed = easeOut(Math.min(1, Math.max(0, (local - (step / size) * write) / EDIT_GROW)));
      if (local < hold) {
        const last = row === start + size - 1 && col >= (rows - 1) / rows - 1e-6;
        if (!last || local < write) return typed;
        return typed * (1 - bump(((local - write) / (hold - write)) * 2 - 1));
      }
      return typed * (1 - easeOut((local - hold) / (duration - hold)));
    };
  },
} satisfies SheetMotion<"duration" | "gap"> & { targets: unknown };

export interface PingSettings {
  duration: number;
  wait: number;
  gap: number;
  ringWidth: number;
}

const PING_ECHO = 0.7;

export const pingMotion = {
  targets(s: PingSettings) {
    return { duration: s.duration, wait: s.wait, gap: s.gap, ringWidth: s.ringWidth };
  },
  cycle: (v) => 2 * Math.max(0.05, v.duration) + Math.max(0, v.wait) + Math.max(0, v.gap),
  swell: (t, v) => {
    const travel = Math.max(0.05, v.duration);
    const width = Math.max(0.05, v.ringWidth);
    const back = travel + Math.max(0, v.wait);
    const span = 1 + 2 * width;
    let ring = Infinity;
    let strength = 1;
    if (t < travel) ring = -width + easeInOut(t / travel) * span;
    else if (t >= back && t < back + travel) {
      ring = 1 + width - easeInOut((t - back) / travel) * span;
      strength = PING_ECHO;
    }
    return ({ d }) => (ring === Infinity ? 0 : strength * bump((d - ring) / width));
  },
} satisfies SheetMotion<"duration" | "wait" | "gap" | "ringWidth"> & { targets: unknown };

export interface StreamSettings {
  duration: number;
  trail: number;
}

const STREAM_PRINT = 0.5;
const STREAM_RISE = 1;

function streamLength(line: number): number {
  const x = Math.sin(line * 12.9898 + 78.233) * 43758.5453;
  return 0.25 + 0.9 * (x - Math.floor(x));
}

export const streamMotion = {
  targets(s: StreamSettings) {
    return { duration: s.duration, trail: s.trail };
  },
  cycle: (v) => 2 * Math.max(0.2, v.duration),
  swell: (t, v) => {
    const duration = Math.max(0.2, v.duration);
    const trail = Math.max(1, v.trail);
    return ({ row, col, rows }) => {
      const since = (t / duration) * rows - row;
      const age = ((since % rows) + rows) % rows;
      const pass = ((Math.floor(since / rows) % 2) + 2) % 2;
      if (col >= streamLength(row + pass * rows)) return 0;
      const printed = age - col * STREAM_PRINT;
      if (printed < 0) return 0;
      const grow = easeOut(Math.min(1, printed / STREAM_RISE));
      if (age < 1) return grow;
      const older = age - 1;
      const level = 1 - (Math.floor(older) + easeOut(older - Math.floor(older))) / trail;
      return grow * Math.max(0, level);
    };
  },
} satisfies SheetMotion<"duration" | "trail"> & { targets: unknown };

export interface PlanSettings {
  duration: number;
  gap: number;
  progress?: number | undefined;
}

const PLAN_PASSES = [
  [0.35, 0.6, 0.42, 0.78, 1],
  [0.22, 0.5, 0.31, 0.66, 0.88, 1],
  [0.45, 0.27, 0.71, 1],
] as const;
const PLAN_MIN_MOVE = 0.35;
const PLAN_STOP = 0.8;
const PLAN_CLEAR = 0.6;
const PLAN_LET_GO = 0.2;
const PLAN_REST = 0.3;
const PLAN_BLINK = 0.5;

function planMoves(duration: number, gap: number) {
  const moves: { from: number; to: number; travel: number; pause: number }[] = [];
  for (const stops of PLAN_PASSES) {
    let from = 0;
    for (const to of stops) {
      const travel = Math.max(PLAN_MIN_MOVE, Math.abs(to - from) * duration);
      moves.push({
        from,
        to,
        travel,
        pause: to >= 1 ? gap + PLAN_CLEAR + PLAN_LET_GO + PLAN_REST : PLAN_STOP,
      });
      from = to;
    }
  }
  return moves;
}

function blinkTwice(x: number): number {
  return x <= 0 || x >= 1 ? 0 : bump(((x * 2) % 1) * 2 - 1);
}

export const planMotion = {
  targets(s: PlanSettings) {
    return {
      duration: s.duration,
      gap: s.gap,
      determinate: s.progress === undefined ? 0 : 1,
      progress: Math.min(1, Math.max(0, s.progress ?? 0)),
    };
  },
  cycle: (v) =>
    planMoves(Math.max(0.5, v.duration), Math.max(0, v.gap)).reduce(
      (sum, m) => sum + m.travel + m.pause,
      0,
    ),
  swell: (t, v) => {
    const gap = Math.max(0, v.gap);
    const moves = planMoves(Math.max(0.5, v.duration), gap);
    const cycle = moves.reduce((sum, m) => sum + m.travel + m.pause, 0);
    const determinate = Math.min(1, Math.max(0, v.determinate));
    const progress = Math.min(1, Math.max(0, v.progress));
    const blink = PLAN_BLINK * (0.5 - 0.5 * Math.cos((4 * Math.PI * t) / cycle));

    let at = t;
    let move = moves[moves.length - 1] ?? { from: 0, to: 1, travel: PLAN_MIN_MOVE, pause: 0 };
    for (const m of moves) {
      if (at < m.travel + m.pause) {
        move = m;
        break;
      }
      at -= m.travel + m.pause;
    }
    const moving = at < move.travel;
    const paused = at - move.travel;

    return ({ row, col, rows }) => {
      let loop = 0;
      if (determinate < 1) {
        const total = rows * rows;
        const index = row * rows + Math.round(col * rows);
        const from = Math.round(move.from * total);
        const to = Math.max(1, Math.round(move.to * total));
        const front = moving ? from + easeInOut(at / move.travel) * (to - from) : to;
        loop = easeOut(Math.min(1, Math.max(0, front - index)));
        if (!moving) {
          if (to >= total) {
            const clear = gap + (row / rows) * PLAN_CLEAR;
            loop *= 1 - easeOut(Math.min(1, Math.max(0, (paused - clear) / PLAN_LET_GO)));
          } else if (index === to - 1) {
            loop *= 1 - blinkTwice(paused / PLAN_STOP);
          }
        }
      }
      let shown = 0;
      if (determinate > 0) {
        const x = progress * rows * rows - (row * rows + Math.round(col * rows));
        const ticked = Math.min(1, Math.max(0, x));
        shown = x >= 0 && x < 1 ? ticked + (1 - ticked) * blink : ticked;
      }
      return determinate * shown + (1 - determinate) * loop;
    };
  },
} satisfies SheetMotion<"duration" | "gap" | "determinate" | "progress"> & { targets: unknown };

export interface CircleSettings {
  duration: number;
  gap: number;
}

const GATHER_WIDTH = 3.5;
const GATHER_LEVEL = 0.6;
const GATHER_RISE = 0.12;
const GATHER_FALL = 0.35;
const GATHER_SEND = 0.6;

function pop(p: number, rise: number, fall: number): number {
  if (p < 0 || p >= rise + fall) return 0;
  return p < rise ? easeOut(p / rise) : 1 - easeOut((p - rise) / fall);
}

export const uploadMotion = {
  targets(s: CircleSettings) {
    return { duration: s.duration, gap: s.gap };
  },
  cycle: (v) => Math.max(0.2, v.duration) + GATHER_RISE + GATHER_FALL + Math.max(0, v.gap),
  swell: (t, v) => {
    const duration = Math.max(0.2, v.duration);
    const half = GATHER_WIDTH / 2;
    const send = pop(t - duration, GATHER_RISE, GATHER_FALL);
    return ({ row, rows }) => {
      if (row === 0) return send;
      const head = -half + (t / duration) * (rows - 1 + half);
      const gather = GATHER_LEVEL * bump((head - (rows - 1 - row)) / half);
      return row === 1 ? Math.max(gather, GATHER_SEND * send) : gather;
    };
  },
} satisfies SheetMotion<"duration" | "gap"> & { targets: unknown };

const AWAIT_BEATS = [
  { at: 0, strength: 1 },
  { at: 0.14, strength: 0.7 },
] as const;
const AWAIT_RISE = 0.05;
const AWAIT_FALL = 0.14;
const AWAIT_RING = 0.35;
const AWAIT_LAG = 0.03;

export const awaitMotion = {
  targets(s: CircleSettings) {
    return { duration: s.duration, gap: s.gap };
  },
  cycle: (v) => Math.max(0.5, v.duration) + Math.max(0, v.gap),
  swell: (t, v) => {
    const duration = Math.max(0.5, v.duration);
    const beat = (time: number) => {
      let s = 0;
      for (const { at, strength } of AWAIT_BEATS) {
        s = Math.max(
          s,
          strength * pop(time - at * duration, AWAIT_RISE * duration, AWAIT_FALL * duration),
        );
      }
      return s;
    };
    const center = beat(t);
    const ring = AWAIT_RING * beat(t - AWAIT_LAG * duration);
    return ({ row }) => (row === 0 ? center : row === 1 ? ring : 0);
  },
} satisfies SheetMotion<"duration" | "gap"> & { targets: unknown };

export interface SearchSettings {
  duration: number;
}

const RADAR_RISE = 0.04;
const RADAR_TRAIL = 0.3;
const RADAR_HUB = 0.5;

export const searchMotion = {
  targets(s: SearchSettings) {
    return { duration: s.duration };
  },
  cycle: (v) => Math.max(0.2, v.duration),
  swell: (t, v) => {
    const head = t / Math.max(0.2, v.duration);
    return ({ row, col }) => {
      if (row === 0) return RADAR_HUB;
      const age = (((head - col) % 1) + 1) % 1;
      if (age < RADAR_RISE) return easeOut(age / RADAR_RISE);
      return bump((age - RADAR_RISE) / RADAR_TRAIL);
    };
  },
} satisfies SheetMotion<"duration"> & { targets: unknown };
