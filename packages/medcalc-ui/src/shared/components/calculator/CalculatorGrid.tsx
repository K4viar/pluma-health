import type * as React from "react";

import { cx } from "./styles";

type CalculatorGridVariant =
  | "one"
  | "two"
  | "three"
  | "aside-main"
  | "aside-main-balanced"
  | "main-aside"
  | "sidebar-right"
  | "auto-fit";

interface CalculatorGridProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  variant?: CalculatorGridVariant;
}

const variantClassName: Record<CalculatorGridVariant, string> = {
  one: "grid-cols-1",
  two: "grid-cols-1 lg:grid-cols-2",
  three: "grid-cols-1 xl:grid-cols-3",
  "aside-main":
    "grid-cols-1 lg:grid-cols-12 [&>*:first-child]:lg:col-span-5 [&>*:last-child]:lg:col-span-7",
  "aside-main-balanced":
    "grid-cols-1 lg:grid-cols-12 [&>*:first-child]:lg:col-span-6 [&>*:last-child]:lg:col-span-6",
  "main-aside":
    "grid-cols-1 lg:grid-cols-12 [&>*:first-child]:lg:col-span-7 [&>*:last-child]:lg:col-span-5",
  "sidebar-right":
    "grid-cols-1 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]",
  "auto-fit": "grid-cols-1 md:grid-cols-2 xl:grid-cols-3",
};

export function CalculatorGrid({
  children,
  className,
  variant = "aside-main",
  ...props
}: CalculatorGridProps) {
  return (
    <div
      className={cx(
        "grid gap-[var(--calculator-gap,0.625rem)] items-start",
        variantClassName[variant],
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
