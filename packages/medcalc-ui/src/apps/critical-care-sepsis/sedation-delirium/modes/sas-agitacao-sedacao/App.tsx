import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateSas } from "@pluma/medcalc-core/apps/critical-care-sepsis/sedation-delirium/modes/sas-agitacao-sedacao/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/sas-agitacao-sedacao";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateSas}
        inputTitle="Agitação / sedação"
        inputSubtitle="Selecione o nível observado no exame atual."
        invalidReason="Selecione explicitamente a SAS observada; não presuma SAS 4."
      />
    </CalculatorCanvas>
  );
}
