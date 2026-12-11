import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateMayo } from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/mayo-completo-para-ucu/calculate";
import {
  parseInput,
  mayoFields,
} from "@pluma/medcalc-presentation/forms/mayo-completo-para-ucu";

export default function App({ meta }: CalculatorAppProps) {
  const displayFields = useLeanFormOptions(meta.id, mayoFields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateMayo}
        inputTitle="Subescores do Mayo original"
        inputSubtitle="Preencha explicitamente frequência, sangramento, endoscopia e avaliação global médica; este não é o Mayo modificado."
      />
    </CalculatorCanvas>
  );
}
