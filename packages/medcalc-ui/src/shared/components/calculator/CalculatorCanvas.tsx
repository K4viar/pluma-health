import type * as React from "react";

import { calculatorCanvasClassName, cx, type CalculatorDensity } from "./styles";
import { CalculatorActionButton } from "./CalculatorActionButton";
import { focusCalculatorValidation } from "./calculatorFocus";

interface CalculatorCanvasProps extends React.HTMLAttributes<HTMLElement> {
  children?: React.ReactNode;
  density?: CalculatorDensity;
  as?: "div" | "section";
  onValidate?: () => void;
}

const densityClassName: Record<CalculatorDensity, string> = {
  compact: "[--calculator-gap:0.625rem] [--calculator-stack-gap:0.5rem]",
  comfortable: "[--calculator-gap:0.75rem] [--calculator-stack-gap:0.625rem]",
};

export function CalculatorCanvas({
  as,
  children,
  density = "compact",
  className,
  onKeyDown,
  onValidate,
  ...props
}: CalculatorCanvasProps) {
  const Component = as ?? "div";
  const validate = (root: HTMLElement | null) => {
    onValidate?.();
    requestAnimationFrame(() => focusCalculatorValidation(root));
  };
  return (
    <Component
      className={cx(calculatorCanvasClassName, densityClassName[density], className)}
      {...props}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || event.key !== "Enter" || event.nativeEvent.isComposing)
          return;
        if (
          !(event.target instanceof HTMLInputElement) ||
          !["text", "number"].includes(event.target.type) ||
          event.target.closest("form")
        )
          return;
        event.preventDefault();
        validate(event.currentTarget);
      }}
    >
      {children}
      {onValidate ? (
        <CalculatorActionButton
          type="button"
          onClick={(event) => validate(event.currentTarget.parentElement)}
        >
          Conferir resultado
        </CalculatorActionButton>
      ) : null}
    </Component>
  );
}
