import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateDas28Esr } from "@pluma/medcalc-core/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-vhs-artrite-reumatoide/calculate";
import {
  parseInput,
  das28EsrFields,
} from "@pluma/medcalc-presentation/forms/das-28-vhs-artrite-reumatoide";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={das28EsrFields}
        parseInput={parseInput}
        evaluateAsync={evaluateDas28Esr}
        inputTitle="Atividade da artrite reumatoide"
        inputSubtitle="DAS28 com VHS em mm/h e avaliação global de saúde/atividade (0 = melhor, 100 = pior) em escala de 0 a 100 mm."
      />
    </CalculatorCanvas>
  );
}
