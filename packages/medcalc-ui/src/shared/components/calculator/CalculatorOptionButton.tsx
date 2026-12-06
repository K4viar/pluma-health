import type * as React from "react";

import { CalculatorBadge } from "./CalculatorBadge";
import {
  calculatorInteractiveFocusClassName,
  calculatorToneStyles,
  cx,
  type CalculatorTone,
} from "./styles";

interface CalculatorOptionButtonProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "title"
> {
  title?: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  selected?: boolean;
  tone?: CalculatorTone;
  stacked?: boolean;
}

export function CalculatorOptionButton({
  badge,
  children,
  className,
  description,
  leading,
  selected = false,
  stacked = false,
  title,
  tone = "neutral",
  trailing,
  type = "button",
  ...props
}: CalculatorOptionButtonProps) {
  const toneStyles = calculatorToneStyles[tone];

  return (
    <button
      type={type}
      aria-pressed={props["aria-pressed"] ?? selected}
      className={cx(
        "btn-tactile btn-surface-press w-full cursor-pointer rounded-md border px-2.5 py-2 text-left active:translate-y-[0.5px] active:scale-[0.985] disabled:active:translate-y-0 disabled:active:scale-100",
        calculatorInteractiveFocusClassName,
        selected ? toneStyles.selected : toneStyles.option,
        stacked ? "min-h-24" : "",
        props.disabled ? "cursor-not-allowed opacity-50" : "",
        className,
      )}
      {...props}
    >
      <div className="flex items-start gap-2">
        {leading ? <span className="mt-0.5 shrink-0">{leading}</span> : null}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {title ? <span className="text-sm font-bold leading-snug">{title}</span> : null}
            {typeof badge === "string" ? (
              <CalculatorBadge tone={tone}>{badge}</CalculatorBadge>
            ) : (
              badge
            )}
          </div>
          {description ? (
            <p className="mt-1 text-xs leading-relaxed opacity-80">{description}</p>
          ) : null}
          {children}
        </div>
        {trailing ? <span className="mt-0.5 shrink-0">{trailing}</span> : null}
      </div>
    </button>
  );
}
