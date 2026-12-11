import * as React from "react";
import { useMemo } from "react";
import { CalendarSearch, Clock } from "lucide-react";

import {
  CalculatorDateInput,
  CalculatorEmptyState,
  CalculatorMetricCard,
  CalculatorPanel,
  useFormFieldErrors,
  useAsyncClinicalEvaluation,
} from "../../../../../../shared/components/calculator/index";

import { fromIsoDate } from "@pluma/medcalc-core/shared/lib/civilDate";

import { evaluateGestCalc } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/calculate";
import type { GestCalcInput } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/schema";

interface Props {
  input: GestCalcInput;
  targetDate: string;
  onTargetDateChange: (date: string) => void;
}

const DateSimulator: React.FC<Props> = ({ input, targetDate, onTargetDateChange }) => {
  const dateBeforeReference = fromIsoDate(targetDate) !== null && targetDate < input.referenceDate;
  const projectionInput = useMemo(
    () => (targetDate && !dateBeforeReference ? { ...input, projectionDate: targetDate } : null),
    [input, targetDate, dateBeforeReference],
  );
  const { evaluation, isLoading } = useAsyncClinicalEvaluation(evaluateGestCalc, projectionInput);
  const projection = evaluation?.ok ? evaluation.value.projection : evaluation;
  const futureGa = projection?.ok ? projection : null;
  const projectionError = dateBeforeReference
    ? "A data da simulação deve ser igual ou posterior à data de referência."
    : projection?.ok === false
      ? projection.reason
      : undefined;
  const { fieldProps } = useFormFieldErrors({ targetDate: projectionError });

  return (
    <CalculatorPanel
      title="Simulador"
      tone="periwinkle"
      icon={calculatorPanelIcon}
      className="h-full"
      contentClassName="flex h-full flex-col gap-3"
    >
      <CalculatorDateInput
        label="Data Futura"
        value={targetDate}
        onChange={onTargetDateChange}
        min={input.referenceDate}
        tone="periwinkle"
        pickerLabel="Abrir seletor de data para simulação"
        {...fieldProps("targetDate")}
      />

      <div className="flex flex-1 flex-col justify-center" aria-live="polite" aria-busy={isLoading}>
        {futureGa ? (
          <CalculatorMetricCard
            tone="periwinkle"
            label="IG Projetada"
            value={
              <span className="inline-flex items-baseline justify-center gap-1">
                <span>{futureGa.weeks}</span>
                <span className="text-xs font-bold text-clinical-muted">s</span>
                <span>{futureGa.days}</span>
                <span className="text-xs font-bold text-clinical-muted">d</span>
              </span>
            }
          />
        ) : (
          <CalculatorEmptyState
            tone="periwinkle"
            density="compact"
            icon={calculatorEmptyStateIcon}
            title={isLoading ? "Calculando…" : "Insira data para simular"}
          />
        )}
      </div>
    </CalculatorPanel>
  );
};

export default DateSimulator;

const calculatorPanelIcon = <Clock className="h-4 w-4" />;
const calculatorEmptyStateIcon = <CalendarSearch className="h-5 w-5" />;
