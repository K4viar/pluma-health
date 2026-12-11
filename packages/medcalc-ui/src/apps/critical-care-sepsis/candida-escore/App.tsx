import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateCandidaScore } from "@pluma/medcalc-core/apps/critical-care-sepsis/candida-escore/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/candida-escore";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCandidaScore}
        inputTitle="Aplicabilidade e fatores de risco"
        inputSubtitle="Confirme primeiro a população derivadora; depois responda aos quatro componentes do escore."
      />
    </CalculatorCanvas>
  );
}
