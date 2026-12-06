import type * as React from "react";

import { calculatorToneStyles, cx, type CalculatorTone } from "./styles";

export type CalculatorBadgeSize = "sm" | "md";
export type CalculatorBadgeEmphasis = "soft" | "solid" | "outline";

interface CalculatorBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  children: React.ReactNode;
  tone?: CalculatorTone;
  size?: CalculatorBadgeSize;
  emphasis?: CalculatorBadgeEmphasis;
  icon?: React.ReactNode;
}

const sizeClassName: Record<CalculatorBadgeSize, string> = {
  sm: "px-2 py-0.5 text-[10px]",
  md: "px-2.5 py-1 text-[11px]",
};

export function CalculatorBadge({
  children,
  className,
  emphasis = "soft",
  icon,
  size = "sm",
  tone = "neutral",
  ...props
}: CalculatorBadgeProps) {
  const toneStyles = calculatorToneStyles[tone];

  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 rounded-full font-mono font-medium uppercase tracking-[0.08em] tabular-nums",
        sizeClassName[size],
        emphasis === "soft" ? toneStyles.badge : "",
        emphasis === "solid" ? toneStyles.selected : "",
        emphasis === "outline"
          ? toneStyles.badge
              .split(" ")
              .filter((cls) => !/(?:^|:)bg-/.test(cls))
              .join(" ")
          : "",
        className,
      )}
      {...props}
    >
      {icon ? <span className="shrink-0">{icon}</span> : null}
      {children}
    </span>
  );
}
