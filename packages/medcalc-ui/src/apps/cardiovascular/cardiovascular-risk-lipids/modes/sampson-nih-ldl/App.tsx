import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateSampson } from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/sampson-nih-ldl/calculate";
import { fields, parseInput } from "@pluma/medcalc-presentation/forms/sampson-nih-ldl";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateSampson}
        inputTitle="Perfil lipídico"
        inputSubtitle="Informe os três resultados do mesmo lipidograma."
      />
    </CalculatorCanvas>
  );
}
