import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateFour } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/coma-four/calculate";
import { parseInput, fourFields } from "@pluma/medcalc-presentation/forms/coma-four";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fourFields}
        parseInput={parseInput}
        evaluateAsync={evaluateFour}
        inputTitle="FOUR"
        inputSubtitle="Selecione cada domínio observado; intubação tem categorias próprias e NT nunca recebe zero."
        invalidReason="Selecione explicitamente os quatro domínios; use NT se algum não puder ser testado."
      />
    </CalculatorCanvas>
  );
}
