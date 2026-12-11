import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateCkdEpi } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-ckd-epi/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/clearance-de-creatinina-ckd-epi";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCkdEpi}
        inputTitle="Creatinina sérica"
        inputSubtitle="Equação CKD-EPI 2021 sem raça para adultos não gestantes e com creatinina estável."
      />
    </CalculatorCanvas>
  );
}
