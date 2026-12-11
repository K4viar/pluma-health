import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateRevisedGeneva } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/revised-geneva/calculate";
import { fields, parseInput } from "@pluma/medcalc-presentation/forms/revised-geneva";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateRevisedGeneva}
        inputSubtitle="Avalie a probabilidade pré-teste de TEP agudo em adultos."
      />
    </CalculatorCanvas>
  );
}
