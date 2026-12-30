import * as React from "react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Calendar } from "lucide-react";

import {
  buildDateInputValue,
  countDigitsBeforeCursor,
  findMaskedCursorPosition,
  openCalendarPicker,
  readFormattedDateDigits,
  formatPartialDateDigits,
  isoDateToDisplay,
} from "../../utils/dateInputMask";
import { fromIsoDate } from "@pluma/medcalc-core/shared/lib/civilDate";

import { CalculatorField } from "./CalculatorField";
import {
  calculatorInputClassName,
  calculatorToneFocusClassName,
  cx,
  type CalculatorTone,
} from "./styles";

interface CalculatorDateInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  tone?: CalculatorTone;
  placeholder?: string;
  pickerLabel?: string;
  required?: boolean;
  helperText?: React.ReactNode;
  error?: React.ReactNode;
  onBlur?: () => void;
}

export function CalculatorDateInput({
  error,
  helperText,
  label,
  max,
  min,
  onChange,
  onBlur,
  pickerLabel = "Abrir seletor de data",
  placeholder = "DD / MM / AAAA",
  required,
  tone = "sage",
  value,
}: CalculatorDateInputProps) {
  const inputId = useId();
  const [displayValue, setDisplayValue] = useState(() => (value ? isoDateToDisplay(value) : ""));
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
    const dateDigits = readFormattedDateDigits(raw, false);
    const clean = dateDigits ?? raw.replace(/\D/g, "").slice(0, 8);
    const formatted = formatPartialDateDigits(clean);
    setDisplayValue(formatted);
    cursorPositionRef.current = findMaskedCursorPosition(
      formatted,
      countDigitsBeforeCursor(raw, cursor),
    );
    onChange(buildDateInputValue(clean));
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
          ref={inputRef}
          type="text"
          inputMode="numeric"
          required={required}
          aria-invalid={error ? true : undefined}
          placeholder={placeholder}
          maxLength={10}
          value={isTyping ? displayValue : value ? isoDateToDisplay(value) : ""}
          onChange={(event) => updateDraft(event.target.value, event.target.selectionStart ?? 0)}
          onPaste={(event) => {
            const raw = event.clipboardData.getData("text");
            if (!readFormattedDateDigits(raw, false)) return;
            event.preventDefault();
            updateDraft(raw, raw.length);
          }}
          onBlur={handleBlur}
          className={cx(
            calculatorInputClassName,
            "min-h-11 pr-11",
            calculatorToneFocusClassName[tone],
          )}
        />
        <button
          type="button"
          aria-label={pickerLabel}
          onClick={() => openCalendarPicker(hiddenDateInputRef.current, inputRef.current)}
          className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-clinical-primary text-clinical-muted transition-colors hover:text-clinical-text"
        >
          <Calendar className="h-4 w-4" aria-hidden="true" />
        </button>
        <input
          aria-label={`${label} no seletor nativo`}
          ref={hiddenDateInputRef}
          type="date"
          value={fromIsoDate(value) ? value : ""}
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
