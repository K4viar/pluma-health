import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateEstimatedAverageGlucose } from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/glicemia-media-estimada-pela-hba1c/calculate";
import {
  fields,
  parseInput,
} from "@pluma/medcalc-presentation/forms/glicemia-media-estimada-pela-hba1c";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateEstimatedAverageGlucose}
        inputTitle="HbA1c"
        inputSubtitle="Informe a hemoglobina glicada em porcentagem DCCT/NGSP."
      />
    </CalculatorCanvas>
  );
}
