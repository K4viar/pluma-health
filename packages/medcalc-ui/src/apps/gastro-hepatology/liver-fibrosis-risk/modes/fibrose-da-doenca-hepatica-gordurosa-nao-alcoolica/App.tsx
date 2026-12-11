import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateNafldFibrosis } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-fibrosis-risk/modes/fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica/calculate";
import {
  parseInput,
  nafldFibrosisFields,
} from "@pluma/medcalc-presentation/forms/fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={nafldFibrosisFields}
        parseInput={parseInput}
        evaluateAsync={evaluateNafldFibrosis}
        inputTitle="NFS em MASLD/DHEM"
        inputSubtitle="Instrumento histórico para probabilidade de fibrose avançada; FIB-4 é preferido na via atual."
      />
    </CalculatorCanvas>
  );
}
