import {
  CalculatorField,
  CalculatorNumberInput,
} from "../../../../shared/components/calculator/index";
import { parseFiniteNumber } from "@pluma/medcalc-core/shared/lib/numbers";

interface SbpGestationalAgeSelectorProps {
  ga: number | null;
  setGa: (value: number | null) => void;
  gestationalDays: string;
  setGestationalDays: (value: string) => void;
}

export default function SbpGestationalAgeSelector({
  ga,
  setGa,
  gestationalDays,
  setGestationalDays,
}: SbpGestationalAgeSelectorProps) {
  return (
    <div id="ga-sbp-select" data-testid="ga-sbp-select">
      <CalculatorField label="Idade gestacional ao nascer" helper="Informe as semanas completas.">
        <CalculatorNumberInput
          id="sbp-birth-weeks"
          value={ga === null ? "" : String(ga)}
          onChange={(value) => setGa(parseFiniteNumber(value))}
          unit="semanas"
          inputMode="numeric"
          step="1"
        />
      </CalculatorField>
      {ga !== null && ga < 35 ? (
        <CalculatorField
          label="Dias adicionais de gestação ao nascer"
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
