import { formatReviewedValue, type CalculatorInputReviewItem } from "@pluma/medcalc-presentation";

export function CalculatorInputReview({ items }: { items: readonly CalculatorInputReviewItem[] }) {
  if (!items.length) return null;
  return (
    <details className="mt-3 rounded-xl border border-clinical-border bg-clinical-bg">
      <summary className="min-h-11 cursor-pointer rounded-xl px-3 py-3 text-sm font-semibold text-clinical-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-primary dark:focus-visible:ring-clinical-primary">
        Entradas utilizadas
      </summary>
      <section aria-label="Entradas utilizadas" className="px-3 pb-3">
        <dl className="space-y-2 text-sm">
          {items.map((item) => (
            <div
              key={`${item.label}/${item.unit ?? ""}`}
              className="flex flex-wrap justify-between gap-x-4 gap-y-1"
            >
              <dt className="text-clinical-muted">{item.label}</dt>
              <dd className="font-semibold tabular-nums text-clinical-text">
                {formatReviewedValue(item.value)}
                {item.unit ? ` ${item.unit}` : ""}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </details>
  );
}
