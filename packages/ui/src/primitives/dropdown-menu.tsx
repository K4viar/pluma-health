import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { INTERACTION_TIMING, shouldKeepSubmenuOpen, type Point } from "./interaction-logic";
import { PopoverLayer } from "./popover";

export function DropdownMenu(props: Omit<ComponentProps<typeof PopoverLayer>, "menu">) {
  return <PopoverLayer {...props} menu />;
}

const itemClassName =
  "flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm outline-none transition-[background-color,color,transform] duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle focus:bg-clinical-surface-subtle focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-clinical-primary active:scale-[0.99] disabled:opacity-50 disabled:active:scale-100 lg:min-h-9";

export function DropdownMenuItem({
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={`${itemClassName} ${className}`}
    />
  );
}

export function DropdownMenuSeparator() {
  return <hr className="my-1 border-t border-clinical-border" />;
}

/**
 * Submenu with a safe triangle (details guide #1): moving diagonally from the
 * trigger towards the panel, across sibling items, does not close it. The
 * close is deferred while the cursor is inside the triangle between the exit
 * point and the panel's near corners, for at most `INTERACTION_TIMING.safeTriangleMs`;
 * a cursor parked elsewhere still closes it. Click/tap toggles (touch has no
 * hover), ArrowRight/Enter opens and focuses the first item, ArrowLeft/Esc
 * closes one level and returns focus to the trigger.
 */
export function DropdownMenuSubmenu({
  label,
  side = "right",
  children,
}: {
  label: ReactNode;
  side?: "left" | "right";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const grace = useRef<{ apex: Point; startedAt: number } | null>(null);
  const panelId = useId();

  const cancelClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    grace.current = null;
  };

  useEffect(() => cancelClose, []);

  // While the cursor is in the safe triangle, keep postponing the close —
  // bounded by the total grace window so the menu never feels stuck.
  useEffect(() => {
    if (!open) return undefined;
    const onMove = (event: globalThis.MouseEvent) => {
      const state = grace.current;
      const rect = panel.current?.getBoundingClientRect();
      if (!state || !rect) return;
      const nearX = side === "right" ? rect.left : rect.right;
      const keep = shouldKeepSubmenuOpen({
        cursor: { x: event.clientX, y: event.clientY },
        apex: state.apex,
        nearTop: { x: nearX, y: rect.top },
        nearBottom: { x: nearX, y: rect.bottom },
        elapsedMs: performance.now() - state.startedAt,
        maxMs: INTERACTION_TIMING.safeTriangleMs,
      });
      if (keep) {
        if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
        const remaining = INTERACTION_TIMING.safeTriangleMs - (performance.now() - state.startedAt);
        closeTimer.current = window.setTimeout(() => setOpen(false), Math.max(0, remaining));
      }
    };
    document.addEventListener("mousemove", onMove);
    return () => document.removeEventListener("mousemove", onMove);
  }, [open, side]);

  const openAndFocus = () => {
    cancelClose();
    setOpen(true);
    requestAnimationFrame(() => {
      panel.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    });
  };

  const onMouseLeave = (event: MouseEvent) => {
    if (!open) return;
    grace.current = {
      apex: { x: event.clientX, y: event.clientY },
      startedAt: performance.now(),
    };
    closeTimer.current = window.setTimeout(() => setOpen(false), INTERACTION_TIMING.safeTriangleMs);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const inPanel = panel.current?.contains(event.target as Node) ?? false;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      cancelClose();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (!inPanel && (event.key === "ArrowRight" || event.key === "Enter" || event.key === " ")) {
      if (event.key === "ArrowRight" && side === "left") return;
      event.preventDefault();
      event.stopPropagation();
      openAndFocus();
      return;
    }
    if (inPanel && event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      cancelClose();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (inPanel && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const items = [
        ...(panel.current?.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled)',
        ) ?? []),
      ];
      const current = items.findIndex((item) => item === document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : event.key === "ArrowDown"
              ? (current + 1) % items.length
              : current < 0
                ? items.length - 1
                : (current - 1 + items.length) % items.length;
      items[next]?.focus();
    }
  };

  return (
    <div
      ref={wrapper}
      className="relative"
      onMouseEnter={() => {
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={onMouseLeave}
      onKeyDown={onKeyDown}
    >
      <button
        ref={trigger}
        type="button"
        role="menuitem"
        tabIndex={-1}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={itemClassName}
        onClick={() => {
          cancelClose();
          setOpen(!open);
        }}
      >
        <span className="min-w-0 flex-1">{label}</span>
        <svg
          aria-hidden="true"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className={side === "left" ? "rotate-180" : ""}
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
      {open ? (
        <div
          ref={panel}
          id={panelId}
          role="menu"
          data-submenu-panel=""
          className={`app-popover absolute top-0 z-30 m-0 max-h-[min(22rem,60dvh)] w-max min-w-44 max-w-[calc(100vw-2rem)] overflow-auto rounded-xl border border-clinical-border bg-clinical-surface-elevated p-1.5 text-clinical-text shadow-md ${side === "right" ? "left-full origin-top-left" : "right-full origin-top-right"}`}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
