// Adapted from lokidotdev/oxyn-frontend (MIT)

/** Seconds (roughly) a changed prop takes to glide to its new value. */
export const SETTLE = 0.12;
/** Color and opacity: faster, since nothing moves (~150ms). */
export const FADE_SETTLE = 0.075;
/** Changing animation: one motion blending into the next (~300ms). */
export const BLEND_SETTLE = 0.15;
/** Pausing: seconds (roughly) the animation takes to coast to a stop (~300ms). */
export const STOP_SETTLE = 0.15;
/** Resuming: seconds (roughly) the animation takes to get back up to speed (~400ms). */
export const START_SETTLE = 0.2;

/** A value that glides toward its target on a critically damped spring: no jump, no overshoot. */
export interface Glide {
  value: number;
  velocity: number;
  target: number;
}

export function glide(value: number): Glide {
  return { value, velocity: 0, target: value };
}

export function snap(g: Glide): void {
  g.value = g.target;
  g.velocity = 0;
}

/** Moves `g` toward its target. Returns false once it has arrived and is at rest. */
export function stepGlide(g: Glide, dt: number, time: number): boolean {
  if (g.value === g.target && g.velocity === 0) return false;
  const omega = 2 / time;
  const x = omega * dt;
  const decay = Math.exp(-x);
  const change = g.value - g.target;
  const temp = (g.velocity + omega * change) * dt;
  g.velocity = (g.velocity - omega * temp) * decay;
  g.value = g.target + (change + temp) * decay;
  if (Math.abs(g.value - g.target) < 1e-3 && Math.abs(g.velocity) < 1e-3) snap(g);
  return true;
}

/** Seconds between active display callbacks, without discarding slow or missed frames. */
export function frameDeltaSeconds(previous: number | null, now: number): number {
  return previous === null ? 0 : Math.max(0, (now - previous) / 1000);
}
