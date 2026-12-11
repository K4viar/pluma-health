import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateCdai } from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/atividade-da-doenca-de-crohn-cdai/calculate";
import {
  parseInput,
  cdaiFields,
} from "@pluma/medcalc-presentation/forms/atividade-da-doenca-de-crohn-cdai";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={cdaiFields}
        parseInput={parseInput}
        evaluateAsync={evaluateCdai}
        inputTitle="CDAI"
        inputSubtitle="Adultos: use totais do diário de sete dias e as definições operacionais de cada domínio."
      />
    </CalculatorCanvas>
  );
}
