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
  const focusFrame = useRef<number | null>(null);
  const grace = useRef<{ apex: Point; startedAt: number } | null>(null);
  const panelId = useId();

  const cancelClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    grace.current = null;
  };

  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    },
    [],
  );

  // While the cursor is in the safe triangle, keep postponing the close —
  // bounded by the total grace window so the menu never feels stuck.
  // Once the cursor moves outside both the wrapper and the triangle, close at once.
  useEffect(() => {
    if (!open) return undefined;
    const onMove = (event: globalThis.MouseEvent) => {
      const state = grace.current;
      const rect = panel.current?.getBoundingClientRect();
      if (!state || !rect) return;
      if (event.target instanceof Node && wrapper.current?.contains(event.target)) return;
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
      } else {
        if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
        closeTimer.current = null;
        grace.current = null;
        setOpen(false);
      }
    };
    document.addEventListener("mousemove", onMove);
    return () => document.removeEventListener("mousemove", onMove);
  }, [open, side]);

  const openAndFocus = () => {
    cancelClose();
    setOpen(true);
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = null;
      panel.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    });
  };

  const onMouseLeave = (event: MouseEvent) => {
    if (!open) return;
    grace.current = {
      apex: { x: event.clientX, y: event.clientY },
      startedAt: performance.now(),
    };
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), INTERACTION_TIMING.safeTriangleMs);
  };

  const openKey = side === "left" ? "ArrowLeft" : "ArrowRight";
  const closeKey = side === "left" ? "ArrowRight" : "ArrowLeft";

  const onTriggerKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      cancelClose();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (event.key === openKey || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      openAndFocus();
    }
  };

  const onPanelKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.key === closeKey) {
      event.preventDefault();
      event.stopPropagation();
      cancelClose();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const items = [
        ...(panel.current?.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled)',
        ) ?? []),
      ];
      if (!items.length) return;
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
        onKeyDown={onTriggerKeyDown}
        onClick={(event) => {
          event.stopPropagation();
          cancelClose();
          setOpen(!open);
        }}
      >
        <span className="inline-flex min-w-0 flex-1 items-center gap-2">{label}</span>
        <svg
          aria-hidden="true"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className={`transition-transform duration-[var(--motion-duration-fast)] ${open ? "rotate-90" : ""} ${side === "left" ? "sm:rotate-180" : "sm:rotate-0"}`}
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>
      {open ? (
        <div
          ref={panel}
          id={panelId}
          role="menu"
          tabIndex={-1}
          data-submenu-panel=""
          onKeyDown={onPanelKeyDown}
          className={`app-popover mt-1 ml-2 border-l border-clinical-border pl-1.5 text-clinical-text sm:absolute sm:top-0 sm:z-30 sm:m-0 sm:max-h-[min(22rem,60dvh)] sm:w-max sm:min-w-44 sm:max-w-[calc(100vw-2rem)] sm:overflow-auto sm:rounded-xl sm:border sm:border-clinical-border sm:bg-clinical-surface-elevated sm:p-1.5 sm:shadow-md ${side === "right" ? "sm:left-full sm:origin-top-left" : "sm:right-full sm:origin-top-right"}`}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
