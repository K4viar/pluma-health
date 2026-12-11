import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateFib4 } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-fibrosis-risk/modes/fib-4/calculate";
import { parseInput, fib4Fields } from "@pluma/medcalc-presentation/forms/fib-4";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fib4Fields}
        parseInput={parseInput}
        evaluateAsync={evaluateFib4}
        inputTitle="Estratificação por FIB-4"
        inputSubtitle="Escolha a via clínica, confirme estabilidade e informe exames obtidos no mesmo contexto."
      />
    </CalculatorCanvas>
  );
}
