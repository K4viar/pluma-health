import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateDetsky } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-detsky/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/risco-cardiaco-de-detsky";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateDetsky}
        inputTitle="Preditores de Detsky"
        inputSubtitle="Índice histórico (1986) para adultos ≥40 anos em cirurgia não cardíaca; não autoriza ou contraindica cirurgia isoladamente."
      />
    </CalculatorCanvas>
  );
}
