import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateGwtgHf } from "@pluma/medcalc-core/apps/cardiovascular/heart-failure-risk/modes/risco-de-mortalidade-na-ic-gwtg/calculate";
import {
  parseInput,
  gwtgHfFields,
} from "@pluma/medcalc-presentation/forms/risco-de-mortalidade-na-ic-gwtg";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={gwtgHfFields}
        parseInput={parseInput}
        evaluateAsync={evaluateGwtgHf}
        inputTitle="Internação por IC"
        inputSubtitle="Faixas de mortalidade do pôster AHA de 2006, calculadas com os dados da admissão. A calibração brasileira é limitada."
      />
    </CalculatorCanvas>
  );
}
