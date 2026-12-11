import { Option, Schema } from "effect";
import { useCallback, useState } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import { type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorCanvas,
  CalculatorPanel,
  CalculatorSegmentedControl,
  SimpleCalculatorApp,
} from "../../../shared/components/calculator/index";

import { evaluateSoreThroat } from "@pluma/medcalc-core/apps/emergency-trauma/sore-throat/calculate";
import { SORE_THROAT_MODES } from "@pluma/medcalc-presentation/forms/soreThroatModes";
import { parseInput, soreThroatFields } from "@pluma/medcalc-presentation/forms/sore-throat";
import {
  soreThroatModeSchema,
  type SoreThroatMode,
} from "@pluma/medcalc-core/apps/emergency-trauma/sore-throat/schema";

export default function App({ meta, tool, onToolChange }: CalculatorAppProps) {
  const [localMode, setLocalMode] = useState<SoreThroatMode>("centor");
  const selected = Schema.decodeUnknownOption(soreThroatModeSchema)(tool?.selection);
  const mode = Option.isSome(selected) ? selected.value : localMode;
  const instrument = meta.tools?.find((item) => item.selection === mode);
  const parseForm = useCallback((form: SimpleFormState) => parseInput(form, mode), [mode]);

  return (
    <CalculatorCanvas>
      <CalculatorPanel
        title="Calculadora em uso"
        subtitle="Cada instrumento tem seu próprio formulário e resultado. A troca inicia um novo formulário."
      >
        <div data-calculator-instrument>
          <CalculatorSegmentedControl
            aria-label="Instrumento para dor de garganta"
            items={SORE_THROAT_MODES}
            value={mode}
            onChange={(value) => (onToolChange ? onToolChange(value) : setLocalMode(value))}
          />
        </div>
      </CalculatorPanel>
      <SimpleCalculatorApp
        key={mode}
        meta={{
          ...meta,
          name: instrument?.name ?? meta.name,
          description: instrument?.description ?? meta.description,
        }}
        fields={soreThroatFields[mode]}
        parseInput={parseForm}
        evaluateAsync={evaluateSoreThroat}
        inputTitle={instrument?.name ?? "Entradas"}
        invalidReason="Informe a idade e responda os critérios deste instrumento para calcular."
      />
    </CalculatorCanvas>
  );
}
