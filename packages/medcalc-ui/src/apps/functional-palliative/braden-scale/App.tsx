import type { CalculatorAppProps } from "../../../registry/contracts";
import { LeanQuestionnaireApp } from "../../../shared/components/calculator/LeanQuestionnaireApp";

import { evaluateBradenScale } from "@pluma/medcalc-core/apps/functional-palliative/braden-scale/calculate";
import { parseInput } from "@pluma/medcalc-presentation/forms/braden-scale";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <LeanQuestionnaireApp
      meta={meta}
      evaluateAsync={evaluateBradenScale}
      parseInput={parseInput}
      inputSubtitle="Para adultos. Selecione a descrição clínica de cada uma das seis subescalas."
    />
  );
}
