import { useState } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorSegmentedControl,
  SimpleCalculatorApp,
} from "../../../shared/components/calculator/index";

import type { FisherInput } from "@pluma/medcalc-core/apps/neurology-stroke-coma/fisher-hemorragia-subaracnoide/schema";
import { evaluateFisher } from "@pluma/medcalc-core/apps/neurology-stroke-coma/fisher-hemorragia-subaracnoide/calculate";
import {
  parseInput,
  fisherFields,
  modifiedFisherFields,
  parseModifiedInput,
} from "@pluma/medcalc-presentation/forms/fisher-hemorragia-subaracnoide";

export default function App({ meta }: CalculatorAppProps) {
  const [mode, setMode] = useState<"classic" | "modified">("classic");
  return (
    <CalculatorCanvas>
      <CalculatorSegmentedControl
        aria-label="Versão da escala de Fisher"
        value={mode}
        onChange={setMode}
        items={calculatorSegmentedControlItems}
      />
      <SimpleCalculatorApp<FisherInput>
        key={mode}
        meta={meta}
        fields={mode === "classic" ? fisherFields : modifiedFisherFields}
        parseInput={mode === "classic" ? parseInput : parseModifiedInput}
        evaluateAsync={evaluateFisher}
        inputTitle="TC de crânio"
        inputSubtitle={
          mode === "classic"
            ? "Selecione o padrão de sangue na TC inicial."
            : "Classifique a espessura da HSA e informe se há sangue nos ventrículos."
        }
      />
    </CalculatorCanvas>
  );
}

const calculatorSegmentedControlItems = [
  { value: "classic", label: "Fisher clássico" },
  { value: "modified", label: "Fisher modificado" },
] as const;
