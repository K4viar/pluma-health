import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateNyha } from "@pluma/medcalc-core/apps/cardiovascular/heart-failure-risk/modes/classificacao-funcional-nyha/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/classificacao-funcional-nyha";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateNyha}
        inputTitle="Classe funcional"
        inputSubtitle="Classificação funcional subjetiva e longitudinal; não é diagnóstico nem estágio A–D."
      />
    </CalculatorCanvas>
  );
}
