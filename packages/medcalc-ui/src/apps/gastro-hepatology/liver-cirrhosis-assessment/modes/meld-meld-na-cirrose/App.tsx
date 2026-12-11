import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateMeld } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/meld-meld-na-cirrose/calculate";
import { parseInput, meldFields } from "@pluma/medcalc-presentation/forms/meld-meld-na-cirrose";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, meldFields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateMeld}
        inputTitle="MELD 3.0 — SNT Brasil"
        inputSubtitle="A idade na inscrição define a equação; a idade atual define o ajuste ×2 do SNT. MELD-Na é legado."
      />
    </CalculatorCanvas>
  );
}
