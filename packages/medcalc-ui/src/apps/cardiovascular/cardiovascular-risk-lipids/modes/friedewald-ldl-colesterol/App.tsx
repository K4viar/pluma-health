import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateFriedewald } from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/friedewald-ldl-colesterol/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/friedewald-ldl-colesterol";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateFriedewald}
        inputTitle="Perfil lipídico"
        inputSubtitle="Estimativa histórica em mg/dL, derivada de plasma em jejum e limitada por triglicerídeos elevados."
      />
    </CalculatorCanvas>
  );
}
