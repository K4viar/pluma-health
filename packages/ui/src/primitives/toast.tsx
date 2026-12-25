import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  INTERACTION_TIMING,
  toastDismissesOnInteraction,
  toastLifetimeMs,
  toastStackTransform,
} from "./interaction-logic";

export type ToastInput = {
  title: string;
  description?: string;
  tone?: "neutral" | "success" | "warning" | "danger" | "error" | "info";
  action?: { label: string; onClick: () => void };
  /**
   * Stays until dismissed or removed by the caller (the returned
   * function), for a condition that remains true — e.g. the session is
   * about to auto-lock. Still never steals focus.
   */
  persistent?: boolean;
};

const ToastContext = createContext<{ toast: (input: ToastInput) => () => void } | null>(null);
const surfaces = {
  neutral: "bg-clinical-surface-elevated",
  success: "bg-clinical-success-surface",
  warning: "bg-clinical-warning-surface",
  danger: "bg-clinical-danger-surface",
  error: "bg-clinical-danger-surface",
  info: "bg-clinical-info-surface",
};

type ToastMessageData = ToastInput & { id: number; createdAt: number };

/**
 * Toast stack (details guide #16): confirmations and undo offers group into
 * one compact stack — only the front (newest) toast is legible, the ones
 * behind peek out — and expand on hover/focus, which pauses every timer so
 * an action such as "Desfazer" never expires while being read. Lifetimes are
 * generous (plain vs. with action), dismissal is
 * always manual too, and focus is never stolen. Important errors are not
 * toasts; they stay persistent where the problem is.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<ToastMessageData[]>([]);
  const [expanded, setExpanded] = useState(false);
  const nextId = useRef(0);
  const dismiss = useCallback((id: number) => {
    setMessages((current) => {
      const next = current.filter((message) => message.id !== id);
      if (next.length === 0) setExpanded(false);
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({
      toast(input: ToastInput) {
        const id = nextId.current++;
        setMessages((current) => [...current, { ...input, id, createdAt: Date.now() }]);
        return () => dismiss(id);
      },
    }),
    [dismiss],
  );

  // Plain confirmations yield to the next interaction instead of covering
  // the following action (e.g. "Receita emitida." over Revisar receita).
  // The short grace keeps the gesture that produced the toast — and a
  // double-click's second press — from dismissing it unseen.
  useEffect(() => {
    if (
      !messages.some((message) =>
        toastDismissesOnInteraction({
          tone: message.tone,
          hasAction: Boolean(message.action),
          persistent: message.persistent,
        }),
      )
    )
      return undefined;
    const dismissPlain = () => {
      const now = Date.now();
      setMessages((current) =>
        current.filter(
          (message) =>
            !toastDismissesOnInteraction({
              tone: message.tone,
              hasAction: Boolean(message.action),
              persistent: message.persistent,
            }) || now - message.createdAt < 800,
        ),
      );
    };
    window.addEventListener("pointerdown", dismissPlain, true);
    window.addEventListener("keydown", dismissPlain, true);
    return () => {
      window.removeEventListener("pointerdown", dismissPlain, true);
      window.removeEventListener("keydown", dismissPlain, true);
    };
  }, [messages]);

  // Newest first: index 0 is the front of the stack.
  const stacked = messages.toReversed();
  const isExpanded = expanded && stacked.length > 0;
  const paused = isExpanded;

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        className="no-print pointer-events-none fixed inset-x-3 bottom-3 z-[70] grid justify-items-end sm:left-auto sm:w-96"
        onMouseEnter={() => setExpanded(true)}
        onMouseLeave={() => setExpanded(false)}
        onFocus={() => setExpanded(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
        }}
      >
        <div className={`relative grid w-full ${isExpanded ? "gap-2" : ""}`}>
          {stacked.map((toast, index) => (
            <ToastMessage
              key={toast.id}
              toast={toast}
              index={index}
              expanded={isExpanded}
              paused={paused}
              dismiss={dismiss}
            />
          ))}
        </div>
        {stacked.length > 1 && !isExpanded ? (
          <output className="sr-only">
            {stacked.length} avisos. Passe o mouse ou foque para ver todos.
          </output>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}

function ToastMessage({
  toast,
  index,
  expanded,
  paused,
  dismiss,
}: {
  toast: ToastMessageData;
  index: number;
  expanded: boolean;
  paused: boolean;
  dismiss: (id: number) => void;
}) {
  const { id, title, description, tone = "neutral", action, persistent } = toast;
  const remaining = useRef(
    toastLifetimeMs(Boolean(action), {
      plain: INTERACTION_TIMING.toastPlainMs,
      action: INTERACTION_TIMING.toastActionMs,
    }),
  );
  const startedAt = useRef<number | null>(null);

  useEffect(() => {
    if (persistent) return undefined;
    if (paused) {
      if (startedAt.current !== null) {
        remaining.current -= performance.now() - startedAt.current;
        startedAt.current = null;
      }
      return undefined;
    }
    startedAt.current = performance.now();
    const timer = window.setTimeout(() => dismiss(id), Math.max(0, remaining.current));
    return () => window.clearTimeout(timer);
  }, [persistent, paused, dismiss, id]);

  const transform = toastStackTransform(index, expanded);
  const behind = !expanded && index > 0;
  return (
    <div
      aria-hidden={behind || undefined}
      inert={behind || undefined}
      className={`app-toast app-toast-stack-item pointer-events-auto grid w-full gap-1 rounded-[18px] border border-clinical-border-strong p-3 text-clinical-text shadow-lg ${surfaces[tone]} ${behind ? "absolute inset-x-0 bottom-0" : "relative"}`}
      style={{
        transform: `translateY(${transform.translateY}px) scale(${transform.scale})`,
        opacity: transform.opacity,
        zIndex: 100 - index,
      }}
    >
      <div role={tone === "danger" || tone === "error" ? "alert" : "status"}>
        <p className="text-sm font-semibold">{title}</p>
        {description ? <p className="mt-0.5 text-sm text-clinical-muted">{description}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {action ? (
          <button
            type="button"
            className="min-h-11 rounded-md px-2 text-sm font-semibold text-clinical-primary underline underline-offset-2 transition-colors duration-[var(--motion-duration-fast)] focus-visible:outline-2 focus-visible:outline-clinical-primary"
            onClick={() => {
              dismiss(id);
              action.onClick();
            }}
          >
            {action.label}
          </button>
        ) : null}
        <button
          type="button"
          className="min-h-11 rounded-md px-2 text-sm text-clinical-text transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface focus-visible:outline-2 focus-visible:outline-clinical-primary"
          onClick={() => dismiss(id)}
        >
          Dispensar
        </button>
      </div>
    </div>
  );
}

export function useToast() {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast requer ToastProvider");
  return value;
}
