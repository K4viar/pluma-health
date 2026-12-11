import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  CalculatorStack,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateBicarbonateReplacement } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/reposicao-de-bicarbonato/calculate";
import {
  bicarbonateReplacementFields,
  parseInput,
} from "@pluma/medcalc-presentation/forms/reposicao-de-bicarbonato";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <CalculatorStack>
        <CalculatorNote title="Estimativa de alto risco — não é prescrição" tone="danger">
          Reproduz um método matemático para adultos com acidemia metabólica grave. Não converta o
          resultado diretamente em dose, volume, ampolas ou velocidade de infusão.
        </CalculatorNote>
        <SimpleCalculatorApp
          meta={meta}
          fields={bicarbonateReplacementFields}
          parseInput={parseInput}
          evaluateAsync={evaluateBicarbonateReplacement}
          inputTitle="Gasometria e contexto"
          inputSubtitle="O alvo parcial e o fator 0,4 são definidos pelo método; não informe um alvo de normalização."
          invalidReason="Confirme população, contexto, peso e os três valores da mesma gasometria."
        />
      </CalculatorStack>
    </CalculatorCanvas>
  );
}
