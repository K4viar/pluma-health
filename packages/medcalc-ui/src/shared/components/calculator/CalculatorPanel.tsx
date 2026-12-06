import type * as React from "react";

import { CalculatorBadge } from "./CalculatorBadge";
import {
  calculatorSurfaceClassName,
  calculatorToneStyles,
  cx,
  type CalculatorTone,
} from "./styles";

interface CalculatorPanelProps extends Omit<
  React.HTMLAttributes<HTMLElement>,
  "children" | "title"
> {
  children?: React.ReactNode;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  eyebrow?: React.ReactNode;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
  badge?: React.ReactNode;
  tone?: CalculatorTone;
  as?: "section" | "div" | "article";
  padding?: "compact" | "default" | "spacious";
  contentClassName?: string;
}

const paddingClassName = {
  compact: "p-3.5",
  default: "p-4",
  spacious: "p-5",
} as const;

export function CalculatorPanel({
  as,
  badge,
  children,
  className,
  contentClassName,
  eyebrow,
  icon,
  actions,
  subtitle,
  title,
  tone = "neutral",
  padding = "default",
  ...props
}: CalculatorPanelProps) {
  const Component = as ?? "section";
  const toneStyles = calculatorToneStyles[tone];
  const hasHeader = eyebrow || title || subtitle || icon || actions || badge;
  const hasTrailing = Boolean(badge || actions);

  return (
    <Component
      className={cx(
        calculatorSurfaceClassName,
        toneStyles.panel,
        toneStyles.panelHover,
        paddingClassName[padding],
        className,
      )}
      {...props}
    >
      {hasHeader ? (
        <div className="mb-3.5 space-y-1.5">
          {eyebrow ? (
            <p
              className={cx(
                "font-mono text-[10px] font-medium uppercase tracking-[0.12em]",
                toneStyles.eyebrow,
              )}
            >
              {eyebrow}
            </p>
          ) : null}
          {icon || title || hasTrailing ? (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              <div className="flex min-w-0 items-center gap-2">
                {icon ? (
                  <span
                    className={cx(
                      "inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-clinical-border bg-clinical-surface text-clinical-text",
                      toneStyles.panel,
                    )}
                  >
                    {icon}
                  </span>
                ) : null}
                {title ? (
                  <h2
                    className={cx(
                      "text-[15px] leading-snug font-semibold tracking-[-0.015em]",
                      toneStyles.title,
                    )}
                  >
                    {title}
                  </h2>
                ) : null}
              </div>
              {hasTrailing ? (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {typeof badge === "string" ? (
                    <CalculatorBadge tone={tone}>{badge}</CalculatorBadge>
                  ) : (
                    badge
                  )}
                  {actions}
                </div>
              ) : null}
            </div>
          ) : null}
          {subtitle ? (
            <p className="w-full text-[13px] leading-relaxed text-clinical-muted">{subtitle}</p>
          ) : null}
        </div>
      ) : null}

      <div className={cx("min-w-0 [overflow-wrap:anywhere]", contentClassName)}>{children}</div>
    </Component>
  );
}
