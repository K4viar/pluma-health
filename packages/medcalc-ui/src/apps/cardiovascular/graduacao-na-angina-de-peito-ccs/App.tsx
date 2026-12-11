import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateCcsAngina } from "@pluma/medcalc-core/apps/cardiovascular/graduacao-na-angina-de-peito-ccs/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/graduacao-na-angina-de-peito-ccs";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCcsAngina}
        inputTitle="Angina estável"
        inputSubtitle="Classifica limitação funcional por angina; não diagnostica síndrome coronariana nem exclui urgência."
      />
    </CalculatorCanvas>
  );
}
