import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateSanFranciscoSyncope } from "@pluma/medcalc-core/apps/emergency-trauma/san-francisco-sincope/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/san-francisco-sincope";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateSanFranciscoSyncope}
        inputTitle="Aplicabilidade e critérios CHESS"
        inputSubtitle="Para síncope ou pré-síncope aguda avaliada no pronto-socorro: confirme primeiro as exclusões da derivação e depois informe os cinco critérios CHESS para desfecho grave em 7 dias."
        invalidReason="Responda às quatro condições de aplicabilidade e informe os cinco critérios CHESS."
      />
    </CalculatorCanvas>
  );
}
