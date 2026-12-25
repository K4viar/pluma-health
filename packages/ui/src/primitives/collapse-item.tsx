import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { INTERACTION_TIMING } from "./interaction-logic";

/**
 * Delete collapse (details guide #20): removing a list item fades it and
 * closes its space over ~240ms so neighbours rise with it instead of jumping
 * under the next click. During the collapse the row takes no clicks and is
 * hidden from assistive tech (the removal is announced by the undo toast).
 * Reduced motion removes it immediately, keeping undo and focus behaviour.
 * Pair with a toast carrying "Desfazer" (#16); mass removal skips this.
 */
export function CollapseItem({
  leaving,
  onCollapsed,
  className = "",
  children,
}: {
  leaving: boolean;
  onCollapsed: () => void;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  const done = useRef(false);

  useLayoutEffect(() => {
    if (!leaving) {
      done.current = false;
      setHeight(undefined);
      return;
    }
    const element = ref.current;
    if (!element) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      if (!done.current) {
        done.current = true;
        onCollapsed();
      }
      return;
    }
    setHeight(element.getBoundingClientRect().height);
    requestAnimationFrame(() => requestAnimationFrame(() => setHeight(0)));
  }, [leaving, onCollapsed]);

  useEffect(() => {
    if (!leaving || height !== 0) return undefined;
    const timer = window.setTimeout(() => {
      if (!done.current) {
        done.current = true;
        onCollapsed();
      }
    }, INTERACTION_TIMING.collapseMs);
    return () => window.clearTimeout(timer);
  }, [leaving, height, onCollapsed]);

  return (
    <div
      ref={ref}
      aria-hidden={leaving || undefined}
      inert={leaving || undefined}
      className={`${leaving ? "app-collapse-item pointer-events-none overflow-hidden opacity-0" : ""} ${className}`}
      style={leaving && height !== undefined ? { height } : undefined}
    >
      {children}
    </div>
  );
}
