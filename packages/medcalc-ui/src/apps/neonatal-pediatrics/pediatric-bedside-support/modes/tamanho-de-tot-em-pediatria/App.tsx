import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluatePediatricEtTube } from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/tamanho-de-tot-em-pediatria/calculate";
import {
  parseInput,
  pediatricEtTubeFields,
} from "@pluma/medcalc-presentation/forms/tamanho-de-tot-em-pediatria";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={pediatricEtTubeFields}
        parseInput={parseInput}
        evaluateAsync={evaluatePediatricEtTube}
        inputTitle="Estimativa por idade"
        inputSubtitle="Faixa de 2–12 anos; mantenha tamanhos adjacentes e confirme posição e pressão do cuff."
        invalidReason="Informe explicitamente a idade entre 2 e 12 anos."
      />
    </CalculatorCanvas>
  );
}
