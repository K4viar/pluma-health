import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateGoldman } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-goldman/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/risco-cardiaco-de-goldman";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateGoldman}
        inputTitle="Preditores de Goldman"
        inputSubtitle="Índice multifatorial histórico (1977) para adultos ≥40 anos em cirurgia não cardíaca; não autoriza ou contraindica cirurgia isoladamente."
      />
    </CalculatorCanvas>
  );
}
