import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateScorad } from "@pluma/medcalc-core/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-dermatite-atopica-scorad/calculate";
import {
  parseInput,
  scoradFields,
} from "@pluma/medcalc-presentation/forms/gravidade-da-dermatite-atopica-scorad";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={scoradFields}
        parseInput={parseInput}
        evaluateAsync={evaluateScorad}
        inputTitle="SCORAD"
        inputSubtitle="Extensão estimada pela regra dos nove (0–100%); seis sinais 0–3; prurido e perda de sono nos últimos 3 dias, 0–10."
      />
    </CalculatorCanvas>
  );
}
