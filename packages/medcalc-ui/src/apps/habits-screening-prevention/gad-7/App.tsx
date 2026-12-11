import type { CalculatorAppProps } from "../../../registry/contracts";
import { LeanQuestionnaireApp } from "../../../shared/components/calculator/LeanQuestionnaireApp";

import { evaluateGad7 } from "@pluma/medcalc-core/apps/habits-screening-prevention/gad-7/calculate";
import { parseInput } from "@pluma/medcalc-presentation/forms/gad-7";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <LeanQuestionnaireApp
      meta={meta}
      evaluateAsync={evaluateGad7}
      parseInput={parseInput}
      inputSubtitle="Para adultos. Informe a frequência dos sintomas nas últimas duas semanas."
    />
  );
}
