import { useId } from "react";

import { CalculatorPanel } from "./CalculatorPanel";
import { calculatorLabelClassName, calculatorSelectClassName } from "./styles";

interface CalculatorInstrumentSelectProps {
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  description?: string;
  notice?: string;
}

export function CalculatorInstrumentSelect({
  value,
  options,
  onChange,
  description,
  notice,
}: CalculatorInstrumentSelectProps) {
  const descriptionId = useId();
  return (
    <CalculatorPanel padding="compact" data-calculator-instrument>
      <div className="grid items-start gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-end sm:gap-5">
        <label className="block min-w-0">
          <span className={calculatorLabelClassName}>Calculadora em uso</span>
          <select
            value={value}
            aria-describedby={descriptionId}
            onChange={(event) => onChange(event.target.value)}
            className={calculatorSelectClassName}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <p id={descriptionId} className="text-xs leading-relaxed text-clinical-muted sm:pb-2.5">
          {description ?? "Trocar de instrumento limpa os dados do caso."}
          {notice ? <span className="mt-1 block">{notice}</span> : null}
        </p>
      </div>
    </CalculatorPanel>
  );
}
