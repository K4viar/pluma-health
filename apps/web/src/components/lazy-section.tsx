import { CatchBoundary } from "@tanstack/react-router";
import { Suspense, type ReactNode } from "react";

/**
 * Lazy chunks are content-hashed and cached immutably; after a server
 * update an already-open session can reference chunk hashes that no longer
 * exist. Without a boundary that failed import would tear down the whole
 * shell (possibly with a draft open in another tab) instead of just this
 * section.
 */
function LazySectionError() {
  return (
    <div
      role="alert"
      className="rounded-lg border border-clinical-border bg-clinical-surface p-4 text-sm"
    >
      <p>Não foi possível carregar esta seção. O aplicativo pode ter sido atualizado.</p>
      <button
        type="button"
        className="mt-2 min-h-11 font-semibold text-sage-800 underline dark:text-sage-200"
        onClick={() => window.location.reload()}
      >
        Recarregar a página
      </button>
    </div>
  );
}

export function LazySection({
  resetKey,
  fallback,
  children,
}: {
  resetKey: string;
  fallback: ReactNode;
  children: ReactNode;
}) {
  return (
    <CatchBoundary getResetKey={() => resetKey} errorComponent={LazySectionError}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </CatchBoundary>
  );
}
