import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateCorticosteroidConversion } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-corticoides/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/conversao-de-corticoides";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCorticosteroidConversion}
        inputTitle="Equivalência glicocorticoide"
        inputSubtitle="Estimativa educativa de equivalência anti-inflamatória sistêmica oral/IV; não prescreve via ou esquema."
      />
    </CalculatorCanvas>
  );
}
