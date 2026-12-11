import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateAbgInterpreter } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/interpretador-de-gasometria-arterial/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/interpretador-de-gasometria-arterial";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateAbgInterpreter}
        inputTitle="Gasometria"
        inputSubtitle="Adulto não gestante: informe pH, PaCO2 e HCO3 da mesma amostra arterial."
        invalidReason="Informe pH, PaCO2 e HCO3 da mesma amostra arterial."
      />
    </CalculatorCanvas>
  );
}
