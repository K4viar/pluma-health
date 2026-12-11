import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  SimpleCalculatorApp,
} from "../../../shared/components/calculator/index";

import { evaluateCargaTabagica } from "@pluma/medcalc-core/apps/habits-screening-prevention/carga-tabagica/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/carga-tabagica";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <CalculatorNote title="Como informar a exposição" tone="info">
        Informe a média de cigarros por dia durante os períodos fumados, inclusive para ex-fumantes;
        se o consumo variou, calcule cada período e some os maços-ano ou use uma média ponderada
        pela duração. Um maço padrão equivale a 20 cigarros. O valor de hoje, isoladamente, não
        representa a exposição cumulativa.
      </CalculatorNote>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCargaTabagica}
        inputTitle="Exposição tabágica"
        inputSubtitle="Estimativa de exposição cumulativa a cigarros; não é diagnóstico nem indicação isolada de rastreamento."
      />
    </CalculatorCanvas>
  );
}
