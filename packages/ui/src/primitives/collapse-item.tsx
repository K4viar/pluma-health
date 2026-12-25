import { useLayoutEffect, useRef, type ReactNode } from "react";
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
  const done = useRef(false);
  const onCollapsedRef = useRef(onCollapsed);
  useLayoutEffect(() => {
    onCollapsedRef.current = onCollapsed;
  }, [onCollapsed]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!leaving) {
      done.current = false;
      if (element) element.style.height = "";
      return undefined;
    }
    if (!element) return undefined;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      if (!done.current) {
        done.current = true;
        onCollapsedRef.current();
      }
      return undefined;
    }
    let firstFrame: number | null = null;
    let secondFrame: number | null = null;
    let timer: number | null = null;
    element.style.height = `${element.getBoundingClientRect().height}px`;
    firstFrame = requestAnimationFrame(() => {
      firstFrame = null;
      secondFrame = requestAnimationFrame(() => {
        secondFrame = null;
        element.style.height = "0px";
        timer = window.setTimeout(() => {
          timer = null;
          if (!done.current) {
            done.current = true;
            onCollapsedRef.current();
          }
        }, INTERACTION_TIMING.collapseMs);
      });
    });
    return () => {
      if (firstFrame !== null) cancelAnimationFrame(firstFrame);
      if (secondFrame !== null) cancelAnimationFrame(secondFrame);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [leaving]);

  return (
    <div
      ref={ref}
      aria-hidden={leaving || undefined}
      inert={leaving || undefined}
      className={`${leaving ? "app-collapse-item pointer-events-none overflow-hidden opacity-0" : ""} ${className}`}
    >
      {children}
    </div>
  );
}
