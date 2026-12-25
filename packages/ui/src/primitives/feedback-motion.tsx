import { useState, type ReactNode } from "react";
import { rollingDelta, staggerDelayMs } from "./interaction-logic";

/**
 * Confirmation feedback from the details guide (#6, #8, #12, #18, #22, #24).
 * Every animation here is a second channel: the text/state it accompanies is
 * legible from the first frame, nothing loops, and the CSS classes only
 * animate under `prefers-reduced-motion: no-preference` (see apps/web
 * styles.css). Clinical values never use these — rolling numbers and pulses
 * are for administrative counters only.
 */

/**
 * Pulse to confirm (#6): when an action's effect lands far from the click
 * (a counter elsewhere on screen), the destination pulses once so the user
 * does not click again "to be sure". One pulse per change, never a loop,
 * never on first render, and never for a clinical alert (alerts are
 * persistent state, not animation).
 */
export function PulseOnChange({
  value,
  className = "",
  children,
}: {
  value: number;
  className?: string;
  children: ReactNode;
}) {
  const [seen, setSeen] = useState({ value, pulses: 0 });
  if (seen.value !== value) setSeen({ value, pulses: seen.pulses + 1 });
  return (
    <span
      data-pulse-count={seen.pulses}
      className={`inline-block tabular-nums ${seen.pulses > 0 ? (seen.pulses % 2 === 1 ? "app-pulse-once" : "app-pulse-once-alt") : ""} ${className}`}
    >
      {children}
    </span>
  );
}

/**
 * Blurred icon swap (#8): a button confirming its own action (copy → copied)
 * crossfades through a light blur instead of cutting dry, so the eye reads
 * "changed state" rather than "glitched". The label text carries the state;
 * the blur only masks the swap. No animation on first render.
 */
export function BlurSwap({
  swapKey,
  className = "",
  children,
}: {
  swapKey: string;
  className?: string;
  children: ReactNode;
}) {
  const [seen, setSeen] = useState({ swapKey, swaps: 0 });
  if (seen.swapKey !== swapKey) setSeen({ swapKey, swaps: seen.swaps + 1 });
  return (
    <span
      className={`inline-flex items-center gap-1.5 ${seen.swaps > 0 ? (seen.swaps % 2 === 1 ? "app-blur-swap" : "app-blur-swap-alt") : ""} ${className}`}
    >
      {children}
    </span>
  );
}

/**
 * Rolling numbers (#12): an administrative counter that changes with trend
 * meaning rolls in the direction of the change and keeps the delta as
 * persistent text, so direction/magnitude are read without memory. NEVER
 * for a clinical value (exam result, dose, vital sign): those are legible
 * in the first frame, and clinical trend is a chart, not an odometer.
 */
export function RollingNumber({ value, className = "" }: { value: number; className?: string }) {
  const [seen, setSeen] = useState<{ value: number; delta: number }>({ value, delta: 0 });
  if (seen.value !== value) {
    setSeen({ value, delta: rollingDelta(seen.value, value).delta });
  }
  const direction = seen.delta > 0 ? "up" : seen.delta < 0 ? "down" : null;
  return (
    <span className={`inline-flex items-baseline gap-1 tabular-nums ${className}`}>
      <span className="sr-only">
        {value}
        {direction ? ` (${seen.delta > 0 ? "+" : ""}${seen.delta})` : ""}
      </span>
      <span aria-hidden="true" className="inline-block overflow-hidden leading-none">
        <span key={value} className={`inline-block ${direction ? `app-roll-${direction}` : ""}`}>
          {value}
        </span>
      </span>
      {direction ? (
        <span aria-hidden="true" className="text-[0.85em] opacity-80">
          {seen.delta > 0 ? `↑${seen.delta}` : `↓${-seen.delta}`}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Checkmark draw (#18): a rare, important completion (document signed,
 * backup restored) draws its check so the eye registers "finished". The
 * confirmation text beside it is legible from the first frame and the next
 * step is available immediately — the animation accompanies, never gates.
 * Routine confirmations use #8 or nothing.
 */
export function CheckmarkDraw({
  size = 20,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`shrink-0 text-clinical-success ${className}`}
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="2"
        className="app-check-circle"
      />
      <path
        d="M8 12.5l2.5 2.5L16 9.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="app-check-path"
      />
    </svg>
  );
}

/**
 * Staggered entrance (#22): onboarding / first-use presentation only, in
 * reading order, total cascade under ~500ms, content interactive during it.
 * Never on a clinical work screen (agenda, chart, encounter) and never per
 * item in a long list.
 */
export function StaggerItem({
  index,
  className = "",
  children,
}: {
  index: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`app-stagger-item ${className}`}
      style={{ animationDelay: `${staggerDelayMs(index)}ms` }}
    >
      {children}
    </div>
  );
}

/**
 * Error shake (#24): a refused code/PIN shakes the field once to point at
 * where the error is. Always together with a legible error message,
 * `aria-invalid` and described-by text — movement is never the only
 * channel, and clinical/safety errors are persistent named messages, not
 * theatre. Increment `shakeKey` per refused attempt.
 */
export function ErrorShake({
  shakeKey,
  className = "",
  children,
}: {
  shakeKey: number;
  className?: string;
  children: ReactNode;
}) {
  // Alternate two identical animation classes instead of changing `key`, so
  // React never unmounts the input inside and keyboard focus stays put.
  const shakeClass =
    shakeKey > 0
      ? shakeKey % 2 === 1
        ? "app-error-shake"
        : "app-error-shake app-error-shake-alt"
      : "";
  return <div className={`${shakeClass} ${className}`}>{children}</div>;
}
