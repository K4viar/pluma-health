import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  CalculatorStack,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateIdealPao2 } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/pao2-ideal-pela-idade/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/pao2-ideal-pela-idade";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <CalculatorStack space="comfortable">
        <CalculatorNote title="Regressão histórica, não limite de normalidade" tone="info">
          A fórmula de Sorbini estima uma média em adultos saudáveis, em decúbito e ar ambiente ao
          nível do mar. Estudos de referência posteriores encontraram coeficientes diferentes; não
          use este valor para excluir hipoxemia.
        </CalculatorNote>
        <SimpleCalculatorApp
          meta={meta}
          fields={fields}
          parseInput={parseInput}
          evaluateAsync={evaluateIdealPao2}
          inputTitle="Idade"
          inputSubtitle="Estima a média de PaO2 pela regressão histórica de Sorbini em ar ambiente ao nível do mar."
        />
      </CalculatorStack>
    </CalculatorCanvas>
  );
}
