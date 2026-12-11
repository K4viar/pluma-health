import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateLee } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee/calculate";
import { parseInput, leeFields } from "@pluma/medcalc-presentation/forms/lee";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={leeFields}
        parseInput={parseInput}
        evaluateAsync={evaluateLee}
        inputTitle="Preditores RCRI"
        inputSubtitle="Cirurgia não cardíaca maior, estável e não urgente (coorte original: adultos ≥50 anos)."
      />
    </CalculatorCanvas>
  );
}
