import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateSic } from "@pluma/medcalc-core/apps/critical-care-sepsis/sic-sepsis-induced-coagulopathy/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/sic-sepsis-induced-coagulopathy";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateSic}
        inputTitle="Sepse e coagulação"
        inputSubtitle="Para adultos com sepse: use plaquetas, PT-INR e a soma SOFA dos quatro componentes do critério SIC."
      />
    </CalculatorCanvas>
  );
}
