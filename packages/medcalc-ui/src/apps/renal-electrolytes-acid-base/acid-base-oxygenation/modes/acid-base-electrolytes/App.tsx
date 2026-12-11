import { Option, Schema } from "effect";
import { useToolNavigation } from "../../../../../shared/components/calculator/useToolNavigation";
import { useCallback, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorCanvas,
  CalculatorInstrumentSelect,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateAcidBaseElectrolytes } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/calculate";
import {
  parseAcidBaseElectrolytesInput,
  getAcidBaseFields,
} from "@pluma/medcalc-presentation/forms/acid-base-electrolytes";
import { ACID_BASE_INSTRUMENTS } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/instruments";
import {
  acidBaseModeSchema,
  type AcidBaseMode,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/schema";

export default function App({ meta, tool, onToolChange }: CalculatorAppProps) {
  const { selectTool, navigationError } = useToolNavigation(onToolChange);
  const [localMode, setLocalMode] = useState<AcidBaseMode>("correctedSodiumKatz");
  const selected = Schema.decodeUnknownOption(acidBaseModeSchema)(tool?.selection);
  const mode = Option.isSome(selected) ? selected.value : localMode;
  const instrument =
    ACID_BASE_INSTRUMENTS.find((item) => item.selection === mode) ?? ACID_BASE_INSTRUMENTS[0];
  const parseForm = useCallback(
    (form: SimpleFormState) => parseAcidBaseElectrolytesInput(form, mode),
    [mode],
  );

  return (
    <CalculatorCanvas>
      <output aria-live="polite">{navigationError}</output>
      {!tool?.mode ? (
        <CalculatorInstrumentSelect
          value={instrument.id}
          options={ACID_BASE_INSTRUMENTS.map((item) => ({ value: item.id, label: item.name }))}
          onChange={(id) => {
            const next = ACID_BASE_INSTRUMENTS.find((item) => item.id === id);
            if (!next) return;
            if (onToolChange) void selectTool(id);
            else setLocalMode(next.selection);
          }}
        />
      ) : null}
      <SimpleCalculatorApp
        key={mode}
        meta={{ ...meta, name: instrument.name, description: instrument.description }}
        fields={getAcidBaseFields(mode)}
        parseInput={parseForm}
        evaluateAsync={evaluateAcidBaseElectrolytes}
        inputTitle="Entradas"
        inputSubtitle={
          mode === "dka" || mode === "hhs"
            ? "Informe os dados disponíveis. Alternativas ausentes permanecem não informadas."
            : "Informe os dados necessários para este cálculo."
        }
        invalidReason="Preencha os campos deste instrumento com valores válidos para calcular."
      />
    </CalculatorCanvas>
  );
}
