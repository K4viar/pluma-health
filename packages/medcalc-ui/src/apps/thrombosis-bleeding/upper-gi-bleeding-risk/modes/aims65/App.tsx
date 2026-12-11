import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateAims65 } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/aims65/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/aims65";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateAims65}
        inputTitle="Sangramento digestivo alto"
        inputSubtitle="Use dados iniciais da admissão."
      />
    </CalculatorCanvas>
  );
}
