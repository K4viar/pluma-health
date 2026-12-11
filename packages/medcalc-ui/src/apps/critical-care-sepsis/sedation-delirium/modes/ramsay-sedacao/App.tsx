import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateRamsay } from "@pluma/medcalc-core/apps/critical-care-sepsis/sedation-delirium/modes/ramsay-sedacao/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/ramsay-sedacao";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateRamsay}
        inputTitle="Sedação"
        inputSubtitle="Selecione o nível observado no exame atual."
        invalidReason="Selecione explicitamente o nível de Ramsay observado; não presuma Ramsay 2."
      />
    </CalculatorCanvas>
  );
}
