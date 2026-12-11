import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateLightCriteria } from "@pluma/medcalc-core/apps/respiratory-oxygenation/light-criteria/calculate";
import { fields, parseInput } from "@pluma/medcalc-presentation/forms/light-criteria";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateLightCriteria}
        inputSubtitle="Use amostras pareadas e o limite superior de LDH do laboratório."
      />
    </CalculatorCanvas>
  );
}
