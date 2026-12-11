import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateChildPugh } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/child-pugh-cirrose/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/child-pugh-cirrose";

export default function App({ meta }: CalculatorAppProps) {
  const displayFields = useLeanFormOptions(meta.id, fields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateChildPugh}
        inputTitle="Cirrose"
        inputSubtitle="Child-Pugh modificado com INR."
      />
    </CalculatorCanvas>
  );
}
