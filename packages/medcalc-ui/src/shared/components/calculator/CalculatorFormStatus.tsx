import type { CalculatorReviewItem, CalculatorReviewState } from "./formStatus";

export function CalculatorFormStatus({
  state,
  items,
  message,
}: {
  state: CalculatorReviewState;
  items: readonly CalculatorReviewItem[];
  message?: string | undefined;
}) {
  if (state === "calculating" || (state === "current" && !message)) return null;
  const uniqueItems = [...new Map(items.map((item) => [item.controlId, item])).values()];
  const missing = uniqueItems.filter((item) => item.kind === "missing").length;
  const invalid = uniqueItems.filter((item) => item.kind === "invalid").length;
  const pendingList = uniqueItems.length ? (
    <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
      {uniqueItems.map((item) => (
        <li key={item.controlId} className="max-w-full">
          <button
            type="button"
            className="cursor-pointer rounded-sm text-left text-xs text-clinical-primary underline decoration-clinical-primary/40 underline-offset-2 transition-[color,opacity,transform] duration-[var(--motion-duration-fast)] hover:decoration-clinical-primary active:translate-y-[0.5px] active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
            onClick={() => {
              if (item.onReview) {
                item.onReview();
                return;
              }
              const target = document.getElementById(item.controlId);
              if (target?.matches("input, select, textarea, button")) target.focus();
              else
                target
                  ?.querySelector<HTMLElement>(
                    "input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)",
                  )
                  ?.focus();
            }}
          >
            {item.kind === "missing" ? "Pendente" : "Revisar"}: {item.label}
          </button>
        </li>
      ))}
    </ul>
  ) : null;
  return (
    <div className="space-y-1.5 text-[13px] text-clinical-muted">
      <p className="font-medium text-clinical-text">
        {message ??
          (state === "awaiting-confirmation"
            ? "Revise e confirme as respostas para ver o resultado."
            : state === "invalid"
              ? "Revise as entradas indicadas."
              : "Preencha as entradas necessárias.")}
      </p>
      {missing || invalid ? (
        <p className="font-mono text-xs tabular-nums text-clinical-muted">
          {[
            missing ? `${missing} ${missing === 1 ? "pendente" : "pendentes"}` : "",
            invalid ? `${invalid} para revisar` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      {/* A long pending list (NIHSS: 15) pushes the form down; the count
          above already says how much is missing, so the links collapse. */}
      {uniqueItems.length > 4 ? (
        <details>
          <summary className="min-h-10 cursor-pointer py-1 text-xs font-medium text-clinical-primary">
            Ver itens pendentes ({uniqueItems.length})
          </summary>
          {pendingList}
        </details>
      ) : (
        pendingList
      )}
    </div>
  );
}
