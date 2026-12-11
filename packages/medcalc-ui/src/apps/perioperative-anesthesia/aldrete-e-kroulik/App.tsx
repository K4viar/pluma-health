import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateAldrete } from "@pluma/medcalc-core/apps/perioperative-anesthesia/aldrete-e-kroulik/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/aldrete-e-kroulik";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateAldrete}
        inputTitle="Recuperação pós-anestésica"
        inputSubtitle="Versão modificada adulta para a SRPA; selecione um descritor por domínio. O limiar não autoriza alta isoladamente."
      />
    </CalculatorCanvas>
  );
}
