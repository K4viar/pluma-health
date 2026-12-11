import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateEstimatedBloodVolume } from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/volemia-estimada/calculate";
import {
  parseInput,
  estimatedBloodVolumeFields,
} from "@pluma/medcalc-presentation/forms/volemia-estimada";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={estimatedBloodVolumeFields}
        parseInput={parseInput}
        evaluateAsync={evaluateEstimatedBloodVolume}
        inputTitle="Antropometria"
        inputSubtitle="Equação de Nadler para estimativa antropométrica em adultos; não é medição direta."
      />
    </CalculatorCanvas>
  );
}
