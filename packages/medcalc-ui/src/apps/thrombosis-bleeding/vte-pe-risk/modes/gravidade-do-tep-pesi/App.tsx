import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluatePesi } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/gravidade-do-tep-pesi/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/gravidade-do-tep-pesi";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluatePesi}
        inputTitle="TEP agudo"
        inputSubtitle="Informe comorbidades e sinais vitais para PESI completo."
      />
    </CalculatorCanvas>
  );
}
