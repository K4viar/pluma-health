import { useLayoutEffect, useRef, useState } from "react";

/**
 * Sliding tabs (details guide #21): the active-tab indicator slides to the
 * new tab instead of teleporting, showing direction and distance. Place
 * inside a `relative` tablist whose tabs carry `data-slide-key`; the
 * indicator measures the active tab and animates only transform/size of
 * itself — zero layout shift for neighbours. Reduced motion swaps instantly
 * (CSS), and `aria-selected` never depends on the animation.
 */
export function SlidingIndicator({
  activeKey,
  mode = "pill",
  className = "",
}: {
  activeKey: string;
  mode?: "pill" | "underline";
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<{ x: number; y: number; width: number; height: number } | null>(
    null,
  );
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    const container = ref.current?.parentElement;
    if (!container) return undefined;
    const measure = () => {
      const tab = container.querySelector<HTMLElement>(
        `[data-slide-key="${CSS.escape(activeKey)}"]`,
      );
      if (!tab) {
        setBox(null);
        return;
      }
      setBox({
        x: tab.offsetLeft,
        y: mode === "underline" ? tab.offsetTop + tab.offsetHeight - 2 : tab.offsetTop,
        width: tab.offsetWidth,
        height: mode === "underline" ? 2 : tab.offsetHeight,
      });
    };
    measure();
    const frame = requestAnimationFrame(() => setReady(true));
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    const activeTab = container.querySelector<HTMLElement>(
      `[data-slide-key="${CSS.escape(activeKey)}"]`,
    );
    if (activeTab) observer.observe(activeTab);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [activeKey, mode]);

  if (!box) return <span ref={ref} aria-hidden="true" className="hidden" />;
  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={`app-tab-indicator pointer-events-none absolute top-0 left-0 ${ready ? "transition-[transform,width,height] duration-[var(--motion-duration-tabs)] ease-out" : ""} ${className}`}
      style={{
        width: box.width,
        height: box.height,
        transform: `translate(${box.x}px, ${box.y}px)`,
      }}
    />
  );
}
