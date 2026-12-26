import { Clock } from "lucide-react";

import {
  CalculatorDateTimeInput,
  CalculatorField,
  CalculatorNumberInput,
  useFormFieldErrors,
  calculatorLegendClassName,
} from "../../../../shared/components/calculator/index";
import { parseBilirubinAgeFields } from "../lib/sharedState";

interface PatientAgeInputProps {
  ageError: string | null;
  days: number | string;
  setDays: (v: number | string) => void;
  hours: number | string;
  setHours: (v: number | string) => void;
  birthDateTime: string;
  setBirthDateTime: (v: string) => void;
}

export default function PatientAgeInput({
  ageError,
  days,
  setDays,
  hours,
  setHours,
  birthDateTime,
  setBirthDateTime,
}: PatientAgeInputProps) {
  const { fieldProps } = useFormFieldErrors(parseBilirubinAgeFields(days, hours).fieldErrors);
  return (
    <fieldset>
      <legend className={calculatorLegendClassName}>
        <Clock className="mr-1 inline-block h-3 w-3 opacity-60" />
        Tempo de Vida
      </legend>

      <div className="mt-2 space-y-3">
        <CalculatorDateTimeInput
          label="Data e Hora de Nascimento"
          value={birthDateTime}
          onChange={setBirthDateTime}
          error={birthDateTime ? ageError : undefined}
          tone="sage"
        />

        <div className="grid grid-cols-2 gap-3">
          <CalculatorField label="Dias completos" htmlFor="days-input" {...fieldProps("days")}>
            <CalculatorNumberInput
              id="days-input"
              data-testid="days-input"
              inputMode="numeric"
              min={0}
              max={14}
              value={String(days)}
              unit="dias"
              onChange={setDays}
            />
          </CalculatorField>
          <CalculatorField label="Horas" htmlFor="hours-input" {...fieldProps("hours")}>
            <CalculatorNumberInput
              id="hours-input"
              data-testid="hours-input"
              inputMode="numeric"
              min={0}
              max={23}
              value={String(hours)}
              unit="h"
              unitInLabel
              onChange={setHours}
            />
          </CalculatorField>
        </div>
      </div>
    </fieldset>
  );
}
