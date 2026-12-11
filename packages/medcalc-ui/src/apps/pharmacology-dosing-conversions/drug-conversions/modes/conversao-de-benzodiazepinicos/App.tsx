import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateBenzodiazepineConversion } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-benzodiazepinicos/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/conversao-de-benzodiazepinicos";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateBenzodiazepineConversion}
        inputTitle="Equivalência aproximada"
        inputSubtitle="Estimativa educativa de dose oral usando diazepam como referência; não prescreve um esquema de troca."
      />
    </CalculatorCanvas>
  );
}
