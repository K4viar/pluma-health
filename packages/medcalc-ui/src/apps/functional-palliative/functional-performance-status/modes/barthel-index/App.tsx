import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { LeanQuestionnaireApp } from "../../../../../shared/components/calculator/LeanQuestionnaireApp";

import { evaluateBarthelIndex } from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/barthel-index/calculate";
import { parseInput } from "@pluma/medcalc-presentation/forms/barthel-index";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <LeanQuestionnaireApp
      meta={meta}
      evaluateAsync={evaluateBarthelIndex}
      parseInput={parseInput}
      inputSubtitle="Versão original de 1965. Selecione o desempenho observado em cada uma das dez atividades."
    />
  );
}
