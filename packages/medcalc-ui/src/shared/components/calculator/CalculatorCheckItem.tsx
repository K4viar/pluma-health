import * as React from "react";

import { CalculatorBadge } from "./CalculatorBadge";
import {
  calculatorErrorClassName,
  calculatorInteractiveFocusClassName,
  calculatorToneStyles,
  cx,
  type CalculatorTone,
} from "./styles";
import { X } from "lucide-react";
import { CalculatorActionButton } from "./CalculatorActionButton";

interface CalculatorCheckItemProps {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  error?: React.ReactNode;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
  badge?: React.ReactNode;
  tone?: CalculatorTone;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  name?: string;
  onClear?: (() => void) | undefined;
}

export function CalculatorCheckItem({
  badge,
  checked,
  className,
  description,
  disabled = false,
  error,
  id,
  name,
  inputClassName,
  label,
  onCheckedChange,
  onClear,
  onBlur,
  tone = "neutral",
}: CalculatorCheckItemProps) {
  const generatedId = React.useId();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const inputId = id ?? generatedId;
  const labelId = React.useId();
  const descriptionId = `${inputId}-description`;
  const errorId = `${inputId}-error`;
  const statusId = `${inputId}-status`;
  const clearId = `${inputId}-clear-label`;
  const descriptionIds = [
    badge ? statusId : null,
    description ? descriptionId : null,
    error ? errorId : null,
  ]
    .filter(Boolean)
    .join(" ");
  const describedBy = descriptionIds || undefined;
  const toneStyles = calculatorToneStyles[tone];

  return (
    <div
      className={cx(
        "flex min-h-11 rounded-xl border text-sm transition-[background-color,border-color,color] duration-[var(--motion-duration-fast)]",
        checked && toneStyles.panel ? toneStyles.panel : "border-clinical-border bg-clinical-bg",
        disabled ? "cursor-not-allowed opacity-60" : "",
        className,
      )}
    >
      <label
        htmlFor={inputId}
        className={cx(
          "flex min-h-11 min-w-0 flex-1 items-start gap-3 px-3 py-2.5",
          disabled ? "cursor-not-allowed" : "cursor-pointer",
        )}
      >
        <input
          ref={inputRef}
          id={inputId}
          name={name}
          aria-labelledby={labelId}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onCheckedChange(event.target.checked)}
          onBlur={onBlur}
          className={cx(
            "mt-0.5 h-4 w-4 shrink-0 rounded accent-clinical-primary",
            calculatorInteractiveFocusClassName,
            inputClassName,
          )}
        />
        <span className="min-w-0 flex-1 break-words">
          <span id={labelId} className="block font-semibold text-clinical-text">
            {label}
          </span>
          {description ? (
            <span
              id={descriptionId}
              className="mt-0.5 block text-[11px] leading-relaxed text-clinical-muted"
            >
              {description}
            </span>
          ) : null}
          {error ? (
            <span
              id={errorId}
              role="alert"
              aria-atomic="true"
              className={cx("block", calculatorErrorClassName)}
            >
              {error}
            </span>
          ) : null}
        </span>
        {badge ? (
          <span id={statusId} className="shrink-0" aria-live="polite">
            {typeof badge === "string" ? (
              <CalculatorBadge tone={tone}>{badge}</CalculatorBadge>
            ) : (
              badge
            )}
          </span>
        ) : null}
      </label>
      {onClear ? (
        <CalculatorActionButton
          size="icon"
          className="shrink-0 self-start"
          variant="ghost"
          disabled={disabled}
          icon={calculatorActionButtonIcon}
          aria-labelledby={`${clearId} ${labelId}`}
          aria-controls={inputId}
          title="Limpar resposta e deixar não confirmado"
          onClick={() => {
            onClear();
            inputRef.current?.focus();
          }}
        >
          <span id={clearId}>Limpar resposta:</span>
        </CalculatorActionButton>
      ) : null}
    </div>
  );
}

const calculatorActionButtonIcon = <X aria-hidden="true" className="h-4 w-4" />;
