import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateTestosterone } from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/testosterona-livre-e-biodisponivel/calculate";
import {
  parseInput,
  testosteroneFields,
} from "@pluma/medcalc-presentation/forms/testosterona-livre-e-biodisponivel";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={testosteroneFields}
        parseInput={parseInput}
        evaluateAsync={evaluateTestosterone}
        inputTitle="Hormônios"
        inputSubtitle="Informe testosterona total e SHBG em nmol/L e albumina sérica em g/dL; não há valores padrão."
        invalidReason="Preencha os três resultados laboratoriais com valores medidos, em unidades corretas e diferentes de zero."
      />
    </CalculatorCanvas>
  );
}
