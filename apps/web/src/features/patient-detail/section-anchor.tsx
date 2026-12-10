import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";

export function focusClinicalSection(element: HTMLElement | null) {
  if (!element) return;
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: "start" });
}

export function SectionAnchor({
  id,
  children,
  className = "",
}: {
  id?: string | undefined;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const hash = useLocation({ select: (location) => location.hash });
  useEffect(() => {
    if (!id || hash.replace(/^#/u, "") !== id) return undefined;
    const frame = window.requestAnimationFrame(() => focusClinicalSection(ref.current));
    return () => window.cancelAnimationFrame(frame);
  }, [id, hash]);
  return (
    <div
      ref={ref}
      id={id}
      tabIndex={id ? -1 : undefined}
      className={`min-w-0 scroll-mt-36 rounded-md focus-visible:outline-2 focus-visible:outline-clinical-primary ${className}`}
    >
      {children}
    </div>
  );
}

export function SectionJump({ id, children }: { id: string; children: ReactNode }) {
  return (
    <a
      href={"#" + id}
      className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-clinical-primary hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
    >
      {children}
    </a>
  );
}
