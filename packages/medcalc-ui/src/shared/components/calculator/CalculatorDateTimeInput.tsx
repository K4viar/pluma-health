import * as React from "react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Calendar } from "lucide-react";

import {
  buildDateTimeInputValue,
  countDigitsBeforeCursor,
  findMaskedCursorPosition,
  openCalendarPicker,
  readFormattedDateDigits,
  formatPartialDateTimeDigits,
  isoDateTimeToDisplay,
} from "../../utils/dateInputMask";
import { parseLocalDateTime } from "@pluma/medcalc-core/shared/lib/localDateTime";

import { CalculatorField } from "./CalculatorField";
import {
  calculatorInputClassName,
  calculatorToneFocusClassName,
  cx,
  type CalculatorTone,
} from "./styles";

interface CalculatorDateTimeInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  tone?: CalculatorTone;
  helperText?: React.ReactNode;
  error?: React.ReactNode;
  onBlur?: () => void;
  required?: boolean;
  ref?: React.Ref<HTMLInputElement>;
}

export function CalculatorDateTimeInput({
  error,
  helperText,
  label,
  max,
  min,
  onChange,
  onBlur,
  required,
  ref,
  tone = "sage",
  value,
}: CalculatorDateTimeInputProps) {
  const inputId = useId();
  const [displayValue, setDisplayValue] = useState(() =>
    value ? isoDateTimeToDisplay(value) : "",
  );
  const [isTyping, setIsTyping] = useState(false);
  const hiddenDateInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cursorPositionRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (cursorPositionRef.current !== null && inputRef.current) {
      inputRef.current.setSelectionRange(cursorPositionRef.current, cursorPositionRef.current);
      cursorPositionRef.current = null;
    }
  });

  const updateDraft = (raw: string, cursor: number) => {
    setIsTyping(true);
    const dateDigits = readFormattedDateDigits(raw, true);
    const clean = dateDigits ?? raw.replace(/\D/g, "").slice(0, 12);
    const formatted = formatPartialDateTimeDigits(clean);
    setDisplayValue(formatted);
    cursorPositionRef.current = findMaskedCursorPosition(
      formatted,
      countDigitsBeforeCursor(raw, cursor),
    );
    onChange(buildDateTimeInputValue(clean));
  };

  const handleBlur = () => {
    setIsTyping(false);
    onBlur?.();
  };

  return (
    <CalculatorField label={label} htmlFor={inputId} helper={helperText} error={error}>
      <div className="relative">
        <input
          id={inputId}
          aria-label={label}
          ref={(input) => {
            inputRef.current = input;
            if (typeof ref === "function") return ref(input);
            if (ref) ref.current = input;
            return undefined;
          }}
          type="text"
          inputMode="numeric"
          required={required}
          aria-invalid={error ? true : undefined}
          placeholder="DD/MM/AAAA HH:MM"
          maxLength={16}
          value={isTyping ? displayValue : value ? isoDateTimeToDisplay(value) : ""}
          onChange={(event) => updateDraft(event.target.value, event.target.selectionStart ?? 0)}
          onPaste={(event) => {
            const raw = event.clipboardData.getData("text");
            if (!readFormattedDateDigits(raw, true)) return;
            event.preventDefault();
            updateDraft(raw, raw.length);
          }}
          onBlur={handleBlur}
          onKeyDown={(event) => {
            if (event.key === "Enter") handleBlur();
          }}
          className={cx(
            calculatorInputClassName,
            "min-h-11 pr-11 text-base font-bold",
            calculatorToneFocusClassName[tone],
          )}
        />
        <button
          type="button"
          aria-label="Abrir seletor de data e hora"
          onClick={() => openCalendarPicker(hiddenDateInputRef.current, inputRef.current)}
          className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-clinical-primary text-clinical-muted transition-colors hover:text-clinical-text"
        >
          <Calendar className="h-4 w-4" aria-hidden="true" />
        </button>
        <input
          aria-label={`${label} no seletor nativo`}
          ref={hiddenDateInputRef}
          type="datetime-local"
          value={parseLocalDateTime(value) ? value : ""}
          onChange={(event) => {
            onChange(event.target.value);
            onBlur?.();
          }}
          max={max}
          min={min}
          className="invisible absolute h-0 w-0"
          tabIndex={-1}
        />
      </div>
    </CalculatorField>
  );
}
