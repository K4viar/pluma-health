/**
 * Pure timing/geometry for the interaction details (details guide), kept
 * separate from the components so the behaviour is testable without a DOM:
 * safe triangle (#1), hold to delete (#2), toast stack (#16), optimistic
 * rollback (#23) and instant tooltips (#25).
 */

/**
 * Timing ceilings from the details guide. `packages/ui` cannot depend on
 * design-tokens (boundary matrix), so the JS-side values live here and the
 * CSS/Android durations live in the tokens; keep both in step.
 */
export const INTERACTION_TIMING = {
  tooltipDelayMs: 500,
  tooltipSkipDelayMs: 300,
  safeTriangleMs: 400,
  holdMs: 1000,
  toastPlainMs: 6000,
  toastActionMs: 12000,
  collapseMs: 240,
  pulseMs: 300,
  blurSwapMs: 180,
  rollingMs: 400,
  checkmarkMs: 600,
  staggerStepMs: 50,
  shakeMs: 300,
} as const;

export type Point = { x: number; y: number };

function sign(a: Point, b: Point, c: Point): number {
  return (a.x - c.x) * (b.y - c.y) - (b.x - c.x) * (a.y - c.y);
}

export function pointInTriangle(point: Point, a: Point, b: Point, c: Point): boolean {
  const d1 = sign(point, a, b);
  const d2 = sign(point, b, c);
  const d3 = sign(point, c, a);
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNegative && hasPositive);
}

/**
 * Safe triangle (#1): while the cursor travels from the submenu trigger
 * (apex) towards the submenu panel, crossing sibling items diagonally must
 * not close it. The switch is deferred only while the cursor is inside the
 * triangle formed by the exit point and the panel's near corners, and never
 * longer than `maxMs` — a cursor parked on a sibling still switches.
 */
export function shouldKeepSubmenuOpen(input: {
  cursor: Point;
  apex: Point;
  nearTop: Point;
  nearBottom: Point;
  elapsedMs: number;
  maxMs: number;
}): boolean {
  if (input.elapsedMs >= input.maxMs) return false;
  return pointInTriangle(input.cursor, input.apex, input.nearTop, input.nearBottom);
}

/**
 * Instant tooltips (#25): the first tooltip waits so it does not flash on a
 * passing cursor; once one has closed, neighbours open with no delay during
 * the grace window, then the full delay returns.
 */
export function tooltipDelayMs(input: {
  now: number;
  lastClosedAt: number | null;
  delayMs: number;
  skipDelayMs: number;
}): number {
  if (input.lastClosedAt === null) return input.delayMs;
  return input.now - input.lastClosedAt <= input.skipDelayMs ? 0 : input.delayMs;
}

/** Hold to delete (#2): progress of a sustained press, clamped to [0, 1]. */
export function holdProgress(startedAt: number, now: number, durationMs: number): number {
  if (durationMs <= 0) return 1;
  return Math.min(1, Math.max(0, (now - startedAt) / durationMs));
}

export function holdCompleted(startedAt: number, now: number, durationMs: number): boolean {
  return holdProgress(startedAt, now, durationMs) >= 1;
}

/**
 * Toast stack (#16): collapsed, only the front toast is legible and the ones
 * behind peek out with a small offset/scale; expanded (hover/focus) every
 * toast is fully visible and timers pause. Index 0 is the front (newest).
 */
export function toastStackTransform(
  index: number,
  expanded: boolean,
): { translateY: number; scale: number; opacity: number } {
  if (expanded || index === 0) return { translateY: 0, scale: 1, opacity: 1 };
  const depth = Math.min(index, 2);
  return { translateY: -10 * depth, scale: 1 - 0.05 * depth, opacity: index > 2 ? 0 : 1 };
}

export function toastLifetimeMs(
  hasAction: boolean,
  lifetimes: { plain: number; action: number },
): number {
  return hasAction ? lifetimes.action : lifetimes.plain;
}

/**
 * A plain confirmation toast ("Receita emitida.") must not sit over the next
 * action: once the clinician interacts with the page again it has been seen
 * and can go. Toasts carrying an action (Desfazer), warnings/errors and
 * persistent notices stay until dismissed or their lifetime ends.
 */
export function toastDismissesOnInteraction(input: {
  tone?: string | undefined;
  hasAction: boolean;
  persistent?: boolean | undefined;
}): boolean {
  if (input.hasAction || input.persistent) return false;
  return input.tone === undefined || input.tone === "neutral" || input.tone === "success";
}

/**
 * Optimistic UI (#23): apply locally at once, persist in the background, and
 * on failure roll the visual state back and surface the error. Never use for
 * irreversible or clinically significant actions (signing, issuing) — those
 * confirm for real. Returns whether the change was confirmed.
 */
export async function runOptimistic<T>(input: {
  apply: () => T;
  rollback: (snapshot: T) => void;
  persist: () => Promise<void>;
  onError: (error: unknown) => void;
}): Promise<boolean> {
  const snapshot = input.apply();
  try {
    await input.persist();
    return true;
  } catch (error) {
    input.rollback(snapshot);
    input.onError(error);
    return false;
  }
}

/**
 * Rolling numbers (#12): direction and magnitude of an administrative
 * counter change. The delta stays as persistent text beside the value;
 * clinical values never roll.
 */
export function rollingDelta(
  previous: number,
  next: number,
): { delta: number; direction: "up" | "down" | null } {
  const delta = next - previous;
  return { delta, direction: delta > 0 ? "up" : delta < 0 ? "down" : null };
}

/**
 * Staggered entrance (#22): 40-60ms between elements, capped so the whole
 * cascade stays under ~500ms. Onboarding/first use only.
 */
export function staggerDelayMs(
  index: number,
  stepMs: number = INTERACTION_TIMING.staggerStepMs,
): number {
  return Math.min(Math.max(index, 0) * stepMs, 250);
}

/** Pulse to confirm (#6): one pulse per change, never on first render. */
export function shouldPulse(previous: number | null, next: number): boolean {
  return previous !== null && previous !== next;
}
