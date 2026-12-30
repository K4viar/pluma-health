import {
  cloneElement,
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ReactElement,
} from "react";
import { INTERACTION_TIMING, tooltipDelayMs } from "./interaction-logic";

/**
 * Instant tooltips (details guide #25): the first tooltip waits
 * `INTERACTION_TIMING.tooltipDelayMs` so it does not flash on a passing cursor; after
 * one closes, neighbours open instantly during the grace window. Keyboard
 * focus shows it without delay and Esc dismisses it. A tooltip never carries
 * essential information or an action — the trigger keeps its own accessible
 * name, and the tooltip only repeats/explains it.
 */

// Shared across every tooltip under one provider: exploring a toolbar is
// one gesture, so the grace window is shared. Without a provider each
// tooltip keeps its own window (still correct, just less instant).
type TooltipGrace = { get: () => number | null; set: (value: number) => void };
const TooltipGraceContext = createContext<TooltipGrace | null>(null);

export function TooltipProvider({ children }: { children: ReactNode }) {
  const lastClosedAt = useRef<number | null>(null);
  const value = useMemo<TooltipGrace>(
    () => ({
      get: () => lastClosedAt.current,
      set: (next) => {
        lastClosedAt.current = next;
      },
    }),
    [],
  );
  return <TooltipGraceContext.Provider value={value}>{children}</TooltipGraceContext.Provider>;
}

type TriggerProps = { "aria-describedby"?: string | undefined };

export function Tooltip({
  label,
  side = "top",
  children,
}: {
  label: string;
  side?: "top" | "bottom";
  children: ReactElement<TriggerProps>;
}) {
  const [visible, setVisible] = useState(false);
  const timer = useRef<number | null>(null);
  const ownLastClosedAt = useRef<number | null>(null);
  const grace = useContext(TooltipGraceContext);
  const id = useId();

  const clearTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const show = (delay: number) => {
    clearTimer();
    if (delay <= 0) setVisible(true);
    else timer.current = window.setTimeout(() => setVisible(true), delay);
  };
  const hide = () => {
    clearTimer();
    if (visible) {
      if (grace) grace.set(performance.now());
      else ownLastClosedAt.current = performance.now();
    }
    setVisible(false);
  };

  // WCAG 1.4.13: Escape dismisses a hovered or focused tooltip without moving the pointer.
  useEffect(() => {
    if (!visible) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      if (grace) grace.set(performance.now());
      else ownLastClosedAt.current = performance.now();
      setVisible(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [visible, grace]);

  if (!label) return children;

  const existingDescribedBy = children.props["aria-describedby"];
  const describedBy = visible
    ? [existingDescribedBy, id].filter(Boolean).join(" ")
    : existingDescribedBy;
  const trigger = cloneElement(children, {
    "aria-describedby": describedBy,
  });

  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() =>
        show(
          tooltipDelayMs({
            now: performance.now(),
            lastClosedAt: grace ? grace.get() : ownLastClosedAt.current,
            delayMs: INTERACTION_TIMING.tooltipDelayMs,
            skipDelayMs: INTERACTION_TIMING.tooltipSkipDelayMs,
          }),
        )
      }
      onMouseLeave={hide}
      onFocus={() => show(0)}
      onBlur={hide}
    >
      {trigger}
      {visible ? (
        <span
          role="tooltip"
          id={id}
          className={`app-tooltip pointer-events-none absolute left-1/2 z-50 -translate-x-1/2 rounded-md border border-clinical-border-strong bg-clinical-surface-elevated px-2 py-1 text-xs whitespace-nowrap text-clinical-text shadow-md ${side === "top" ? "bottom-full mb-1.5 origin-bottom" : "top-full mt-1.5 origin-top"}`}
        >
          {label}
        </span>
      ) : null}
    </span>
  );
}
