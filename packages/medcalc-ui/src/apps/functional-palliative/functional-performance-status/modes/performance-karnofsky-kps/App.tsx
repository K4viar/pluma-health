import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateKps } from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/performance-karnofsky-kps/calculate";
import {
  parseInput,
  kpsFields,
} from "@pluma/medcalc-presentation/forms/performance-karnofsky-kps";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={kpsFields}
        parseInput={parseInput}
        evaluateAsync={evaluateKps}
        inputTitle="Performance status"
        inputSubtitle="Selecione a descrição funcional atual."
      />
    </CalculatorCanvas>
  );
}
