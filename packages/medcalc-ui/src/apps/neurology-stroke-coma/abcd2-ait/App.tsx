import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateAbcd2 } from "@pluma/medcalc-core/apps/neurology-stroke-coma/abcd2-ait/calculate";
import { abcd2Fields, parseInput } from "@pluma/medcalc-presentation/forms/abcd2-ait";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={abcd2Fields}
        parseInput={parseInput}
        evaluateAsync={evaluateAbcd2}
        inputTitle="AIT"
        inputSubtitle="Informe dados da apresentação inicial."
      />
    </CalculatorCanvas>
  );
}
