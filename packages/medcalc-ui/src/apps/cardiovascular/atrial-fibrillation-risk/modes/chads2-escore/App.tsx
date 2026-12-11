import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateChads2 } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads2-escore/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/chads2-escore";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateChads2}
        inputTitle="Critérios"
        inputSubtitle="CHADS2 histórico para risco tromboembólico."
      />
    </CalculatorCanvas>
  );
}
