import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateCpis } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/cpis-pneumonia-hospitalar/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/cpis-pneumonia-hospitalar";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCpis}
        inputTitle="Domínios CPIS"
        inputSubtitle="Uso legado apenas na suspeita de PAV em paciente sob ventilação mecânica."
      />
    </CalculatorCanvas>
  );
}
