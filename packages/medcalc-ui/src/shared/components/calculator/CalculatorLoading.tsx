import { DotCircle, Skeleton } from "@pluma/ui";
import { useEffect, useState, type ReactNode } from "react";

/**
 * The one waiting shape for MedCalc (UI audit D-30): a named inline status
 * for short waits and a form-shaped skeleton for panel loads. Space is
 * reserved immediately; the bars only appear after a short delay so fast
 * loads do not flash. Skeleton bars never imply a clinical result.
 */
export function CalculatorLoadingInline({ children }: { children: ReactNode }) {
  return (
    <output className="inline-flex min-h-6 items-center gap-2 text-xs text-clinical-muted">
      <DotCircle animation="process" size={16} decorative className="text-clinical-primary" />
      <span>{children}</span>
    </output>
  );
}

export function CalculatorLoadingPanel({ label }: { label: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 150);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="relative grid min-h-64 content-start gap-3" aria-busy="true">
      <output className="absolute" aria-label={label}>
        <span className="sr-only">{label}</span>
      </output>
      <div
        aria-hidden="true"
        className={`grid content-start gap-3 transition-opacity duration-200 motion-reduce:transition-none ${
          visible ? "opacity-100" : "opacity-0"
        }`}
      >
        <Skeleton className="h-5 w-56 max-w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-2/3" />
        <Skeleton className="mt-2 h-4 w-40 max-w-full" />
      </div>
    </div>
  );
}

/**
 * Chart-shaped waiting state (D-30 residual): reserves the plot area so the
 * curve does not push the result when it arrives. Bars are axes-shaped
 * placeholders only — they never imply a value, percentile or zone.
 */
export function CalculatorChartSkeleton({ label }: { label: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 150);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="relative grid min-h-64 content-start gap-3" aria-busy="true">
      <output className="absolute" aria-label={label}>
        <span className="sr-only">{label}</span>
      </output>
      <div
        aria-hidden="true"
        className={`grid content-start gap-3 transition-opacity duration-200 motion-reduce:transition-none ${
          visible ? "opacity-100" : "opacity-0"
        }`}
      >
        <Skeleton className="h-5 w-48 max-w-full" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}
