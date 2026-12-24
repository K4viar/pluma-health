import { CalculatorLoadingInline } from "./CalculatorLoading";
import type * as React from "react";

import { CalculatorBadge } from "./CalculatorBadge";
import { CalculatorPanel } from "./CalculatorPanel";
import { calculatorToneStyles, cx, type CalculatorTone } from "./styles";
import { type CalculatorInputReviewItem } from "@pluma/medcalc-presentation";
import { CalculatorInputReview } from "./CalculatorInputReview";

interface CalculatorResultProps extends Omit<React.HTMLAttributes<HTMLElement>, "title"> {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  eyebrow?: React.ReactNode;
  value?: React.ReactNode;
  unit?: React.ReactNode;
  badge?: React.ReactNode;
  summary?: React.ReactNode;
  warnings?: React.ReactNode;
  updateStatus?: string | undefined;
  recommendations?: readonly string[];
  aside?: React.ReactNode;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  tone?: CalculatorTone;
  children?: React.ReactNode;
  inputs?: readonly CalculatorInputReviewItem[] | undefined;
  status?: "current" | "incomplete";
}

export function CalculatorResult({
  actions,
  aside,
  badge,
  children,
  className,
  eyebrow = "Resultado",
  footer,
  inputs,
  recommendations,
  subtitle,
  summary,
  status = "current",
  title,
  tone = "neutral",
  unit,
  updateStatus,
  value,
  warnings,
  ...props
}: CalculatorResultProps) {
  const toneStyles = calculatorToneStyles[tone];

  return (
    <CalculatorPanel
      data-calculator-result={status}
      aria-label={typeof title === "string" ? `Resultado: ${title}` : undefined}
      tabIndex={-1}
      title={title}
      subtitle={subtitle}
      eyebrow={eyebrow}
      badge={
        typeof badge === "string" ? <CalculatorBadge tone={tone}>{badge}</CalculatorBadge> : badge
      }
      tone={tone}
      className={cx(
        toneStyles.result,
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-700 dark:focus-visible:ring-sage-300",
        className,
      )}
      {...props}
    >
      {status === "current" || updateStatus ? (
        <div className="mb-2 flex min-h-6 items-center">
          {updateStatus ? (
            <CalculatorLoadingInline>{updateStatus}</CalculatorLoadingInline>
          ) : (
            <output className="text-xs text-clinical-muted">
              Atualizado automaticamente com as entradas válidas.
            </output>
          )}
        </div>
      ) : null}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1">
          {value !== undefined || summary ? (
            <output
              className="block"
              aria-label={typeof title === "string" ? title : undefined}
              aria-live="polite"
              aria-atomic="true"
            >
              {value !== undefined && value !== null ? (
                <div className="flex items-end gap-2">
                  <p
                    data-calculator-result-value
                    className={cx(
                      "font-mono text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl",
                      toneStyles.resultValue,
                    )}
                  >
                    {value}
                  </p>
                  {unit ? (
                    <span className="pb-1 font-mono text-sm font-medium text-clinical-muted">
                      {unit}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {summary ? (
                <p className="mt-2 text-sm font-semibold leading-relaxed text-clinical-text">
                  {summary}
                </p>
              ) : null}
            </output>
          ) : null}
          {warnings ? <div className="mt-3">{warnings}</div> : null}
          {recommendations?.length ? (
            <ul className="mt-2 space-y-1.5 text-sm leading-relaxed text-clinical-muted">
              {recommendations.map((recommendation) => (
                <li key={recommendation}>{recommendation}</li>
              ))}
            </ul>
          ) : null}
          {children ? <div className="mt-3">{children}</div> : null}
        </div>
        {aside ? <div className="shrink-0 lg:max-w-xs">{aside}</div> : null}
      </div>
      {actions ? <div className="mt-3 print:hidden">{actions}</div> : null}
      {inputs ? <CalculatorInputReview items={inputs} /> : null}
      {footer ? <div className="mt-4">{footer}</div> : null}
    </CalculatorPanel>
  );
}
