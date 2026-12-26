import * as React from "react";
import { useContext, useId, useRef } from "react";

import { CalculatorFieldLabelContext } from "./fieldContext";
import { calculatorInputClassName, cx } from "./styles";
import { X } from "lucide-react";
import { CalculatorActionButton } from "./CalculatorActionButton";

export type CalculatorNumberInputSize = "default" | "compact";

type NativeNumberInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "className" | "inputMode" | "onChange" | "size" | "type" | "value"
>;

export interface CalculatorNumberInputProps extends NativeNumberInputProps {
  allowNegative?: boolean;
  value: string;
  onChange: (value: string) => void;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  unit?: React.ReactNode;
  unitInLabel?: boolean;
  size?: CalculatorNumberInputSize;
  className?: string;
  containerClassName?: string;
}

export function CalculatorNumberInput({
  allowNegative = false,
  className,
  containerClassName,
  inputMode = "decimal",
  onChange,
  size = "default",
  unit,
  unitInLabel,
  value,
  ...props
}: CalculatorNumberInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const isCompact = size === "compact";
  const unitId = useId();
  const fieldLabel = useContext(CalculatorFieldLabelContext);
  const label = props["aria-label"] ?? fieldLabel;
  const escapedUnit =
    typeof unit === "string" ? unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : undefined;
  const hasUnitInLabel =
    unitInLabel ??
    (escapedUnit && label
      ? new RegExp(`(^|[\\s(\\[])${escapedUnit}(?=$|[\\s)\\]])`, "i").test(label)
      : false);
  const shouldDescribeUnit = Boolean(unit) && !hasUnitInLabel;
  // Put the compact unit description first so field help and validation remain
  // the final, actionable context announced by screen readers on focus.
  const describedBy = [shouldDescribeUnit ? unitId : undefined, props["aria-describedby"]]
    .filter(Boolean)
    .join(" ");
  const unitPadding =
    typeof unit === "string" && unit.length > 0
      ? `max(${isCompact ? 3.5 : 4}rem, calc(${Array.from(unit).length}ch + ${isCompact ? 1 : 1.5}rem))`
      : undefined;
  // A bare numeric placeholder ("120", "40") reads as a measured value in a
  // clinical form; mark it as an example. Unit placeholders ("kg") stay.
  const placeholder =
    props.placeholder && /^[\d.,/]+$/u.test(props.placeholder.trim())
      ? `Ex.: ${props.placeholder.trim()}`
      : props.placeholder;
  const input = (
    <input
      {...props}
      placeholder={placeholder}
      ref={inputRef}
      aria-describedby={describedBy || undefined}
      type="text"
      inputMode={inputMode}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      style={unitPadding ? { ...props.style, paddingInlineEnd: unitPadding } : props.style}
      className={cx(
        calculatorInputClassName,
        isCompact ? "px-2 py-1 text-[11px] font-bold" : null,
        unit ? (isCompact ? "pr-14" : "pr-16") : null,
        className,
      )}
    />
  );

  return (
    <div className={cx("flex min-w-0 items-center gap-1.5", containerClassName)}>
      <div className="relative min-w-0 flex-1">
        {input}
        {shouldDescribeUnit ? (
          <span id={unitId} className="sr-only">
            Unidade: {unit}
          </span>
        ) : null}
        {unit ? (
          <span
            aria-hidden="true"
            className={cx(
              "pointer-events-none absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-clinical-muted",
              isCompact ? "right-2 text-[10px]" : "right-3 text-xs",
            )}
          >
            {unit}
          </span>
        ) : null}
      </div>
      {allowNegative && !props.disabled && !props.readOnly ? (
        <CalculatorActionButton
          className="min-h-[44px] min-w-[44px]"
          aria-label="Alternar sinal negativo"
          aria-pressed={value.trim().startsWith("-")}
          data-deselectable="true"
          onClick={() => {
            const draft = value.trim();
            onChange(draft.startsWith("-") ? draft.slice(1) : `-${draft.replace(/^\+/, "")}`);
            inputRef.current?.focus();
          }}
        >
          +/−
        </CalculatorActionButton>
      ) : null}
      {value !== "" && !props.disabled && !props.readOnly ? (
        <CalculatorActionButton
          size="icon"
          variant="ghost"
          aria-label={`Limpar ${label ?? "valor"}`}
          title={`Limpar ${label ?? "valor"}`}
          icon={calculatorActionButtonIcon}
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
        >
          Limpar {label ?? "valor"}
        </CalculatorActionButton>
      ) : null}
    </div>
  );
}

const calculatorActionButtonIcon = <X aria-hidden="true" className="h-4 w-4" />;
