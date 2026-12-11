import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateApache } from "@pluma/medcalc-core/apps/critical-care-sepsis/apache-ii/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/apache-ii";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateApache}
        inputTitle="APACHE-II"
        inputSubtitle="Use o valor mais anormal de cada variável nas primeiras 24 h após a admissão na UTI, temperatura retal e Glasgow pré-sedação."
      />
    </CalculatorCanvas>
  );
}
