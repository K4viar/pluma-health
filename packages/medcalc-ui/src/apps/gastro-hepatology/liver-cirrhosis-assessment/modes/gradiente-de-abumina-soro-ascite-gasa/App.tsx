import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateSaag } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/gradiente-de-abumina-soro-ascite-gasa/calculate";
import {
  fields,
  parseInput,
} from "@pluma/medcalc-presentation/forms/gradiente-de-abumina-soro-ascite-gasa";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateSaag}
        inputTitle="Albumina"
        inputSubtitle="Use valores pareados de soro e líquido ascítico."
      />
    </CalculatorCanvas>
  );
}
