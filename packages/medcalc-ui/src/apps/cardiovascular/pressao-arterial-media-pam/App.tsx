import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateMeanArterialPressure } from "@pluma/medcalc-core/apps/cardiovascular/pressao-arterial-media-pam/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/pressao-arterial-media-pam";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateMeanArterialPressure}
        inputTitle="Pressão arterial"
        inputSubtitle="Estimativa indireta para ritmo e onda de pulso usuais; 65 mmHg não é um limite universal."
      />
    </CalculatorCanvas>
  );
}
