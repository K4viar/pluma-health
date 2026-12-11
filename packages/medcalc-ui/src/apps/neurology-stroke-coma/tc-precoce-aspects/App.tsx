import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateAspects } from "@pluma/medcalc-core/apps/neurology-stroke-coma/tc-precoce-aspects/calculate";
import { aspectsFields, parseInput } from "@pluma/medcalc-presentation/forms/tc-precoce-aspects";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={aspectsFields}
        parseInput={parseInput}
        evaluateAsync={evaluateAspects}
        inputTitle="Regiões com alteração precoce"
        inputSubtitle="Na TC sem contraste do hemisfério sintomático, marque cada região do território da ACM com ou sem alteração isquêmica precoce."
        invalidReason="Selecione presença ou ausência de alteração em todas as 10 regiões ASPECTS. O escore não deve ser inferido quando alguma região não puder ser avaliada."
      />
    </CalculatorCanvas>
  );
}
