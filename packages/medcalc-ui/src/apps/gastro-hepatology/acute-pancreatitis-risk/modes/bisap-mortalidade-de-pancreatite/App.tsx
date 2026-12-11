import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateBisap } from "@pluma/medcalc-core/apps/gastro-hepatology/acute-pancreatitis-risk/modes/bisap-mortalidade-de-pancreatite/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/bisap-mortalidade-de-pancreatite";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateBisap}
        inputTitle="Pancreatite aguda"
        inputSubtitle="Adultos com pancreatite aguda diagnosticada: use os piores valores e achados das primeiras 24 horas."
        invalidReason="Preencha todos os cinco componentes; dado ausente não equivale a critério negativo."
      />
    </CalculatorCanvas>
  );
}
