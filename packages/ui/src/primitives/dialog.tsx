import { useLayoutEffect, useId, useRef, type ReactNode } from "react";

export type DialogProps = {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  className?: string;
  children: ReactNode;
};

export function Dialog(props: DialogProps) {
  return <Modal {...props} placement="center" />;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  className = "",
  children,
  placement,
}: DialogProps & { placement: "center" | "left" | "right" }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const titleId = useId();
  const descriptionId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return undefined;
    const previousFocus = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-dialog-initial-focus]")?.focus();
    return () => {
      dialog.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, [open]);

  if (!open) return null;

  const position = {
    center: "m-auto max-h-[min(85dvh,44rem)] w-[calc(100%-2rem)] max-w-xl rounded-2xl",
    left: "app-drawer app-drawer-left inset-y-0 right-auto left-0 h-dvh max-h-none w-[min(100%,30rem)]",
    right:
      "app-drawer app-drawer-right inset-y-0 right-0 left-auto h-dvh max-h-none w-[min(100%,30rem)]",
  }[placement];

  return (
    <dialog
      ref={dialogRef}

      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className={`no-print overflow-auto border border-clinical-border bg-clinical-surface-elevated p-0 text-clinical-text shadow-xl backdrop:bg-clinical-bg/70 ${position} ${className}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget;
        if (backdropPress.current) event.preventDefault();
      }}
      onClick={(event) => {
        if (backdropPress.current && event.target === event.currentTarget && event.detail <= 1)
          onClose();
        backdropPress.current = false;
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || event.defaultPrevented) return;
        const focusable = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]',
          ),
        ].filter(
          (element) =>
            element.tabIndex >= 0 &&
            !element.matches(":disabled") &&
            !element.closest("[inert], [hidden]") &&
            element.getClientRects().length > 0 &&
            getComputedStyle(element).visibility === "visible",
        );
        const target = event.shiftKey ? focusable.at(-1) : focusable[0];
        const edge = event.shiftKey ? focusable[0] : focusable.at(-1);
        if (
          target &&
          (document.activeElement === edge ||
            !focusable.some((item) => item === document.activeElement))
        ) {
          event.preventDefault();
          target.focus();
        }
      }}
    >
      <div>
        <header className="flex items-start justify-between gap-4 border-b border-clinical-border px-5 py-3">
          <div className="min-w-0 self-center">
            <h2 id={titleId} className="text-base font-semibold">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="mt-1 text-sm text-clinical-muted">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Fechar"
            className="grid size-11 shrink-0 place-items-center rounded-lg text-clinical-muted transition-[background-color,color,transform] duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle active:scale-95 focus-visible:outline-2 focus-visible:outline-clinical-primary md:size-9"
            onClick={onClose}
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
