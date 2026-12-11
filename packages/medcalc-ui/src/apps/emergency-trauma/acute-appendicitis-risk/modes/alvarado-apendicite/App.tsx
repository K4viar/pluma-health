import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateAlvarado } from "@pluma/medcalc-core/apps/emergency-trauma/acute-appendicitis-risk/modes/alvarado-apendicite/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/alvarado-apendicite";

export default function App({ meta }: CalculatorAppProps) {
  const displayFields = useLeanFormOptions(meta.id, fields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateAlvarado}
        inputTitle="Critérios MANTRELS"
        inputSubtitle="Informe todos os oito componentes. O escore apoia a estratificação; não confirma apendicite nem indica cirurgia isoladamente."
        invalidReason="Responda todos os critérios e informe temperatura e leucócitos para calcular."
      />
    </CalculatorCanvas>
  );
}
