import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateDas28Crp } from "@pluma/medcalc-core/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-pcr-artrite-reumatoide/calculate";
import {
  parseInput,
  das28CrpFields,
} from "@pluma/medcalc-presentation/forms/das-28-pcr-artrite-reumatoide";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={das28CrpFields}
        parseInput={parseInput}
        evaluateAsync={evaluateDas28Crp}
        inputTitle="Atividade da artrite reumatoide"
        inputSubtitle="DAS28 com PCR em mg/L e avaliação global de saúde/atividade (0 = melhor, 100 = pior) em escala de 0 a 100 mm."
      />
    </CalculatorCanvas>
  );
}
