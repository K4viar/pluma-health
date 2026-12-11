import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluatePadua } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/padua/calculate";
import { parseInput, paduaFields } from "@pluma/medcalc-presentation/forms/padua";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={paduaFields}
        parseInput={parseInput}
        evaluateAsync={evaluatePadua}
        inputTitle="Paciente clínico internado"
        inputSubtitle="Marque fatores de risco de TEV presentes na internação."
      />
    </CalculatorCanvas>
  );
}
