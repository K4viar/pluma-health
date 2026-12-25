import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
  type FocusEvent,
} from "react";

type PopoverProps = {
  label: string;
  title?: string;
  labelTrigger?: boolean;
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  side?: "top" | "bottom";
  className?: string;
  triggerClassName?: string;
  testId?: string;
};

function menuItems(panel: HTMLElement | null) {
  // Items inside an open submenu belong to that submenu's own keyboard
  // navigation; the parent menu cycles only its direct items (plus the
  // submenu trigger, which opens with ArrowRight/Enter).
  return [
    ...(panel?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []),
  ].filter((item) => !item.closest("[data-submenu-panel]"));
}

export function Popover(props: PopoverProps) {
  return <PopoverLayer {...props} />;
}

export function PopoverLayer({
  label,
  title,
  labelTrigger = true,
  trigger,
  children,
  align = "start",
  side = "bottom",
  className = "",
  triggerClassName = "",
  testId,
  menu = false,
}: PopoverProps & { menu?: boolean }) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const panelId = useId();
  const startAtEnd = useRef(false);

  useEffect(() => {
    if (!open) return undefined;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  function dismissWithFocus() {
    button.current?.focus();
    setOpen(false);
  }

  function onBlur(event: FocusEvent<HTMLElement>) {
    if (event.relatedTarget && !wrapper.current?.contains(event.relatedTarget)) setOpen(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented) return;
    if (open && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dismissWithFocus();
      return;
    }
    if (!menu || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (!open) {
      startAtEnd.current = event.key === "ArrowUp" || event.key === "End";
      setOpen(true);
      return;
    }
    const items = menuItems(panel.current);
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

  useEffect(() => {
    if (!open) return;
    if (menu) {
      const items = menuItems(panel.current);
      (startAtEnd.current ? items.at(-1) : items[0])?.focus();
      startAtEnd.current = false;
    } else {
      panel.current?.focus();
    }
  }, [open, menu]);

  const originClassName =
    side === "top"
      ? align === "end"
        ? "origin-bottom-right"
        : "origin-bottom-left"
      : align === "end"
        ? "origin-top-right"
        : "origin-top-left";
  const panelClassName = `app-popover ${side === "top" ? "app-popover-top" : ""} ${originClassName} absolute z-30 m-0 max-h-[min(22rem,60dvh)] w-max min-w-44 max-w-[calc(100vw-2rem)] overflow-auto rounded-xl border border-clinical-border bg-clinical-surface-elevated p-1.5 text-clinical-text shadow-md ${align === "end" ? "right-0 left-auto" : "left-0 right-auto"} ${side === "top" ? "bottom-full top-auto mb-1.5" : "top-full bottom-auto mt-1.5"} ${className}`;

  return (
    <div ref={wrapper} className="relative">
      <button
        ref={button}
        type="button"
        data-testid={testId}
        aria-label={labelTrigger ? label : undefined}
        title={title ?? label}
        aria-haspopup={menu ? "menu" : "dialog"}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={`group rounded-lg transition-[background-color,color,transform] duration-[var(--motion-duration-fast)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary ${triggerClassName}`}
        onClick={() => setOpen(!open)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      >
        {trigger}
      </button>
      {open && menu ? (
        <div
          ref={(element) => {
            panel.current = element;
          }}
          id={panelId}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          className={panelClassName}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest('[role="menuitem"]'))
              dismissWithFocus();
          }}
        >
          {children}
        </div>
      ) : open ? (
        <dialog
          open
          ref={(element) => {
            panel.current = element;
          }}
          id={panelId}
          aria-label={label}
          tabIndex={-1}
          className={panelClassName}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("[data-popover-close]"))
              dismissWithFocus();
          }}
        >
          {children}
        </dialog>
      ) : null}
    </div>
  );
}
