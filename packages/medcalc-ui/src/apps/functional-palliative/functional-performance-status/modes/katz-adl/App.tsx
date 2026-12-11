import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { LeanQuestionnaireApp } from "../../../../../shared/components/calculator/LeanQuestionnaireApp";

import { evaluateKatzAdl } from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/katz-adl/calculate";
import { parseInput } from "@pluma/medcalc-presentation/forms/katz-adl";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <LeanQuestionnaireApp
      meta={meta}
      evaluateAsync={evaluateKatzAdl}
      parseInput={parseInput}
      inputSubtitle="Versão HIGN. Avalie o desempenho habitual. Considere independente quem realiza a atividade sem supervisão, orientação ou ajuda pessoal ativa, conforme as exceções descritas em cada item."
    />
  );
}
