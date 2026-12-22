import { CatchBoundary, type ErrorComponentProps } from "@tanstack/react-router";
import { createContext, Suspense, useContext, useEffect, useMemo, type ReactNode } from "react";

function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "ChunkLoadError" ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/iu.test(
      error.message,
    )
  );
}

const LazySectionErrorContext = createContext<{
  readonly modal: boolean;
  readonly onClose?: (() => void) | undefined;
}>({ modal: false });

/**
 * Lazy chunks are content-hashed and cached immutably; after a server
 * update an already-open session can reference chunk hashes that no longer
 * exist. Without a boundary that failed import would tear down the whole
 * shell (possibly with a draft open in another tab) instead of just this
 * section.
 */
function LazySectionError({ error }: ErrorComponentProps) {
  const { modal, onClose } = useContext(LazySectionErrorContext);

  useEffect(() => {
    if (!modal || !onClose) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modal, onClose]);

  const message = isChunkLoadError(error)
    ? "Não foi possível carregar esta seção. O aplicativo pode ter sido atualizado."
    : "Ocorreu um erro ao exibir esta seção.";
  const content = (
    <div
      role="alert"
      className="rounded-lg border border-clinical-border bg-clinical-surface p-4 text-sm text-clinical-text shadow-lg"
    >
      <p>{message}</p>
      <div className="mt-2 flex flex-wrap gap-3">
        <button
          type="button"
          className="min-h-11 font-semibold text-sage-800 underline dark:text-sage-200"
          onClick={() => window.location.reload()}
        >
          Recarregar a página
        </button>
        {onClose ? (
          <button
            type="button"
            className="min-h-11 font-medium text-clinical-muted underline"
            onClick={onClose}
          >
            Fechar
          </button>
        ) : null}
      </div>
    </div>
  );
  if (!modal) return content;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-md">{content}</div>
    </div>
  );
}

export function LazySection({
  resetKey,
  fallback,
  modal = false,
  onClose,
  children,
}: {
  resetKey: string;
  fallback: ReactNode;
  modal?: boolean;
  onClose?: () => void;
  children: ReactNode;
}) {
  const errorContext = useMemo(() => ({ modal, onClose }), [modal, onClose]);
  return (
    <LazySectionErrorContext.Provider value={errorContext}>
      <CatchBoundary getResetKey={() => resetKey} errorComponent={LazySectionError}>
        <Suspense fallback={fallback}>{children}</Suspense>
      </CatchBoundary>
    </LazySectionErrorContext.Provider>
  );
}
