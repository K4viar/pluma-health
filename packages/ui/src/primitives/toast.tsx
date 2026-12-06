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

export type ToastInput = {
  title: string;
  description?: string;
  tone?: "neutral" | "success" | "warning" | "danger" | "error" | "info";
  action?: { label: string; onClick: () => void };
};

const ToastContext = createContext<{ toast: (input: ToastInput) => void } | null>(null);
const surfaces = {
  neutral: "bg-clinical-surface-elevated",
  success: "bg-clinical-success-surface",
  warning: "bg-clinical-warning-surface",
  danger: "bg-clinical-danger-surface",
  error: "bg-clinical-danger-surface",
  info: "bg-clinical-info-surface",
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<Array<ToastInput & { id: number }>>([]);
  const nextId = useRef(0);
  const dismiss = useCallback((id: number) => {
    setMessages((current) => current.filter((message) => message.id !== id));
  }, []);

  const value = useMemo(
    () => ({
      toast(input: ToastInput) {
        const id = nextId.current++;
        setMessages((current) => [...current, { ...input, id }]);
      },
    }),
    [],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="no-print pointer-events-none fixed inset-x-3 bottom-3 z-[70] grid justify-items-end gap-2 sm:left-auto sm:w-96">
        {messages.map(({ id, ...toast }) => (
          <ToastMessage key={id} id={id} toast={toast} dismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastMessage({
  id,
  toast,
  dismiss,
}: {
  id: number;
  toast: ToastInput;
  dismiss: (id: number) => void;
}) {
  const onDismiss = useCallback(() => dismiss(id), [dismiss, id]);
  const { title, description, tone = "neutral", action } = toast;
  useEffect(() => {
    if (action) return undefined;
    const timer = window.setTimeout(() => dismiss(id), 6000);
    return () => window.clearTimeout(timer);
  }, [action, dismiss, id]);

  return (
    <div
      className={`app-toast pointer-events-auto grid w-full gap-1 rounded-xl border border-clinical-border-strong p-3 text-clinical-text shadow-lg ${surfaces[tone]}`}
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
              onDismiss();
              action.onClick();
            }}
          >
            {action.label}
          </button>
        ) : null}
        <button
          type="button"
          className="min-h-11 rounded-md px-2 text-sm text-clinical-text transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface focus-visible:outline-2 focus-visible:outline-clinical-primary"
          onClick={onDismiss}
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
