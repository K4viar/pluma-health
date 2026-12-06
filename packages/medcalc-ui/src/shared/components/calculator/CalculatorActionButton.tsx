import type * as React from "react";

import {
  calculatorInteractiveFocusClassName,
  calculatorToneStyles,
  cx,
  type CalculatorTone,
} from "./styles";

export type CalculatorActionButtonVariant = "neutral" | "primary" | "danger" | "ghost";
export type CalculatorActionButtonSize = "sm" | "md" | "icon";
export type CalculatorActionButtonContentAlign = "center" | "between";

interface CalculatorActionButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: CalculatorActionButtonVariant;
  size?: CalculatorActionButtonSize;
  tone?: CalculatorTone;
  icon?: React.ReactNode;
  trailingIcon?: React.ReactNode;
  contentAlign?: CalculatorActionButtonContentAlign;
  fullWidth?: boolean;
  loading?: boolean;
}

const sizeClassName: Record<CalculatorActionButtonSize, string> = {
  sm: "min-h-11 px-3 py-2 text-xs",
  md: "min-h-11 px-3 py-2.5 text-sm",
  icon: "size-11 p-0",
};

const contentAlignClassName: Record<CalculatorActionButtonContentAlign, string> = {
  center: "justify-center",
  between: "justify-between",
};

function getVariantClassName(variant: CalculatorActionButtonVariant, tone: CalculatorTone) {
  if (variant === "primary") return calculatorToneStyles[tone].selected;
  if (variant === "danger") return calculatorToneStyles.danger.selected;
  if (variant === "ghost") {
    return "border-transparent bg-transparent text-clinical-muted hover:bg-clinical-bg hover:text-clinical-text";
  }
  return calculatorToneStyles.neutral.option;
}

function renderLeadingIcon(loading: boolean, icon: React.ReactNode) {
  if (loading) {
    return (
      <span
        aria-hidden="true"
        className="h-3.5 w-3.5 animate-spin rounded-full motion-reduce:animate-none border-2 border-current border-t-transparent"
      />
    );
  }

  return icon ? <span className="shrink-0">{icon}</span> : null;
}

function renderButtonContent(size: CalculatorActionButtonSize, children: React.ReactNode) {
  return size === "icon" ? <span className="sr-only">{children}</span> : children;
}

function renderTrailingIcon(size: CalculatorActionButtonSize, trailingIcon: React.ReactNode) {
  if (size === "icon") return null;
  return trailingIcon ? <span className="shrink-0">{trailingIcon}</span> : null;
}

export function CalculatorActionButton({
  children,
  className,
  contentAlign = "center",
  disabled,
  fullWidth = false,
  icon,
  loading = false,
  size = "md",
  tone = "neutral",
  trailingIcon,
  type = "button",
  variant = "neutral",
  ...props
}: CalculatorActionButtonProps) {
  const isDisabled = (disabled ?? false) || loading;

  return (
    <button
      type={type}
      disabled={isDisabled}
      className={cx(
        "btn-tactile btn-surface-press inline-flex cursor-pointer items-center gap-1.5 rounded-md border font-medium active:translate-y-[0.5px] active:scale-[0.975]",
        calculatorInteractiveFocusClassName,
        sizeClassName[size],
        contentAlignClassName[contentAlign],
        fullWidth ? "w-full" : "",
        getVariantClassName(variant, tone),
        isDisabled ? "cursor-not-allowed opacity-60 active:scale-100" : "",
        className,
      )}
      {...props}
    >
      {renderLeadingIcon(loading, icon)}
      {renderButtonContent(size, children)}
      {renderTrailingIcon(size, trailingIcon)}
    </button>
  );
}
