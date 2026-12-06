import type * as React from "react";

import { cx } from "./styles";

type CalculatorStackSpace = "none" | "tight" | "compact" | "comfortable" | "loose";

interface CalculatorStackProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  space?: CalculatorStackSpace;
}

const spaceClassName: Record<CalculatorStackSpace, string> = {
  none: "gap-0",
  tight: "gap-1",
  compact: "gap-[var(--calculator-stack-gap,0.5rem)]",
  comfortable: "gap-3",
  loose: "gap-[var(--calculator-gap,0.625rem)]",
};

export function CalculatorStack({
  children,
  className,
  space = "compact",
  ...props
}: CalculatorStackProps) {
  return (
    <div className={cx("flex flex-col", spaceClassName[space], className)} {...props}>
      {children}
    </div>
  );
}
