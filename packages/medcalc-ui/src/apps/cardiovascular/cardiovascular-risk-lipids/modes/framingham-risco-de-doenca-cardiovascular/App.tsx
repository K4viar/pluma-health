import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateFramingham } from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/framingham-risco-de-doenca-cardiovascular/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/framingham-risco-de-doenca-cardiovascular";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateFramingham}
        inputTitle="Fatores de risco"
        inputSubtitle="Modelo histórico Framingham 2008 para adultos de 30–74 anos sem doença cardiovascular basal."
      />
    </CalculatorCanvas>
  );
}
