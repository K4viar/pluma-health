import {
  CalculatorField,
  CalculatorNumberInput,
  useFormFieldErrors,
} from "../../../../shared/components/calculator/index";

interface SbpGestationalAgeSelectorProps {
  gaDraft: string;
  gaError?: string | undefined;
  onGaDraftChange: (value: string) => void;
  showGestationalDays: boolean;
  gestationalDays: string;
  gestationalDaysError?: string | undefined;
  setGestationalDays: (value: string) => void;
}

export default function SbpGestationalAgeSelector({
  gaDraft,
  gaError,
  onGaDraftChange,
  showGestationalDays,
  gestationalDays,
  gestationalDaysError,
  setGestationalDays,
}: SbpGestationalAgeSelectorProps) {
  const { fieldProps } = useFormFieldErrors({
    ga: gaError,
    birthGestationalDays: gestationalDaysError,
  });

  return (
    <div id="ga-sbp-select" data-testid="ga-sbp-select">
      <CalculatorField
        label="Idade gestacional ao nascer"
        htmlFor="sbp-birth-weeks"
        {...fieldProps("ga")}
        helper="Informe as semanas completas (22 a 45)."
      >
        <CalculatorNumberInput
          id="sbp-birth-weeks"
          value={gaDraft}
          onChange={onGaDraftChange}
          unit="semanas"
          inputMode="numeric"
          step="1"
        />
      </CalculatorField>
      {showGestationalDays ? (
        <CalculatorField
          label="Dias adicionais de gestação ao nascer"
          htmlFor="sbp-birth-days"
          {...fieldProps("birthGestationalDays")}
          helper="De 0 a 6. A Tabela 10 usa a idade gestacional corrigida na coleta."
        >
          <CalculatorNumberInput
            id="sbp-birth-days"
            value={gestationalDays}
            onChange={setGestationalDays}
            unit="dias"
            inputMode="numeric"
            step="1"
          />
        </CalculatorField>
      ) : null}
    </div>
  );
}
