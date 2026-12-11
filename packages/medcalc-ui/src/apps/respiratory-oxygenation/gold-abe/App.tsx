import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateGoldAbe } from "@pluma/medcalc-core/apps/respiratory-oxygenation/gold-abe/calculate";
import { fields, parseInput } from "@pluma/medcalc-presentation/forms/gold-abe";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateGoldAbe}
        inputTitle="Avaliação inicial da DPOC"
        inputSubtitle="Use em adultos com DPOC confirmada."
      />
    </CalculatorCanvas>
  );
}
