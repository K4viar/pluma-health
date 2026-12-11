import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateEcog } from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/performance-ecog/calculate";
import { parseInput, ecogFields } from "@pluma/medcalc-presentation/forms/performance-ecog";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={ecogFields}
        parseInput={parseInput}
        evaluateAsync={evaluateEcog}
        inputTitle="Performance status"
        inputSubtitle="Selecione a descrição funcional atual."
      />
    </CalculatorCanvas>
  );
}
