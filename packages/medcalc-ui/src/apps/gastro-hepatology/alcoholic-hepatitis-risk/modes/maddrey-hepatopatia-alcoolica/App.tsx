import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateMaddrey } from "@pluma/medcalc-core/apps/gastro-hepatology/alcoholic-hepatitis-risk/modes/maddrey-hepatopatia-alcoolica/calculate";
import {
  parseInput,
  maddreyFields,
} from "@pluma/medcalc-presentation/forms/maddrey-hepatopatia-alcoolica";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={maddreyFields}
        parseInput={parseInput}
        evaluateAsync={evaluateMaddrey}
        inputTitle="Hepatite associada ao álcool"
        inputSubtitle="Função discriminante de Maddrey modificada (mDF); use TP em segundos e bilirrubina em mg/dL."
        invalidReason="Preencha os dois tempos de protrombina e a bilirrubina total."
      />
    </CalculatorCanvas>
  );
}
