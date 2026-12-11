import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateIronDeficit } from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/deficit-de-ferro-corporal/calculate";
import {
  parseInput,
  ironDeficitFields,
} from "@pluma/medcalc-presentation/forms/deficit-de-ferro-corporal";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={ironDeficitFields}
        parseInput={parseInput}
        evaluateAsync={evaluateIronDeficit}
        inputTitle="Dados para a estimativa de Ganzoni"
        inputSubtitle="Informe peso, hemoglobinas e depósito definidos pelo protocolo; o resultado não é uma prescrição de ferro."
      />
    </CalculatorCanvas>
  );
}
