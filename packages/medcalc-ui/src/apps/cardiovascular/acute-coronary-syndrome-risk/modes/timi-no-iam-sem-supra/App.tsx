import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateTimiNste } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-sem-supra/calculate";
import {
  parseInput,
  timiNsteFields,
} from "@pluma/medcalc-presentation/forms/timi-no-iam-sem-supra";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={timiNsteFields}
        parseInput={parseInput}
        evaluateAsync={evaluateTimiNste}
        inputTitle="Critérios TIMI"
        inputSubtitle="IAM sem supra ou angina instável."
      />
    </CalculatorCanvas>
  );
}
