import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateMdrd } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-mdrd/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/clearance-de-creatinina-mdrd";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateMdrd}
        inputTitle="Comparação MDRD histórica"
        inputSubtitle="Ramo sem multiplicador 1,212; não use como eTFG atual."
      />
    </CalculatorCanvas>
  );
}
