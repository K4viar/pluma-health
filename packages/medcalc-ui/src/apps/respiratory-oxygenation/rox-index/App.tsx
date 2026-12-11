import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";
import { evaluateRox } from "@pluma/medcalc-core/apps/respiratory-oxygenation/rox-index/calculate";
import { fields, parseInput } from "@pluma/medcalc-presentation/forms/rox-index";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateRox}
        inputTitle="ROX na cânula nasal de alto fluxo"
        inputSubtitle="Use medidas simultâneas e o horário real após início da CNAF. A avaliação clínica e o suporte necessário não devem aguardar o escore."
      />
    </CalculatorCanvas>
  );
}
