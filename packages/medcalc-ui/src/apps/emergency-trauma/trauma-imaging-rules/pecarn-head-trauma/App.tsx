import type { CalculatorAppProps } from "../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../shared/components/calculator/index";

import { evaluatePecarn } from "@pluma/medcalc-core/apps/emergency-trauma/trauma-imaging-rules/pecarn-head-trauma/calculate";
import { fields, parseInput } from "@pluma/medcalc-presentation/forms/pecarn-head-trauma";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluatePecarn}
        inputTitle="Trauma craniano pediátrico"
        inputSubtitle="Confirme a aplicabilidade e as exclusões. Responda aos achados comuns e aos da faixa etária do paciente."
      />
    </CalculatorCanvas>
  );
}
