import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluatePhenytoinLevel } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/nivel-serico-total-de-fenitoina/calculate";
import {
  parseInput,
  phenytoinLevelFields,
} from "@pluma/medcalc-presentation/forms/nivel-serico-total-de-fenitoina";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={phenytoinLevelFields}
        parseInput={parseInput}
        evaluateAsync={evaluatePhenytoinLevel}
        inputTitle="Nível total em adulto"
        inputSubtitle="Estima o total normalizado, mas exige nível livre quando a ligação proteica pode estar alterada."
      />
    </CalculatorCanvas>
  );
}
