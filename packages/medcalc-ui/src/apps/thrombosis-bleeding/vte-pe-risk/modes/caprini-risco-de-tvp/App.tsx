import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateCaprini } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/caprini-risco-de-tvp/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/caprini-risco-de-tvp";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCaprini}
        inputTitle="Risco de tromboembolismo venoso"
        inputSubtitle="Caprini 2013 para adultos cirúrgicos. Registre os achados na janela de cada pergunta e reavalie se o quadro mudar."
      />
    </CalculatorCanvas>
  );
}
