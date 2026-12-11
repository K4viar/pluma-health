import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateRass } from "@pluma/medcalc-core/apps/critical-care-sepsis/sedation-delirium/modes/rass-agitacao-sedacao/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/rass-agitacao-sedacao";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateRass}
        inputTitle="Agitação / sedação"
        inputSubtitle="Selecione o nível observado no exame atual."
        invalidReason="Selecione explicitamente o RASS observado; não presuma RASS 0."
      />
    </CalculatorCanvas>
  );
}
