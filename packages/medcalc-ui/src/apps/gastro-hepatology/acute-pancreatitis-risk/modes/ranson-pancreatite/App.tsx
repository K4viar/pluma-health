import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateRanson } from "@pluma/medcalc-core/apps/gastro-hepatology/acute-pancreatitis-risk/modes/ranson-pancreatite/calculate";
import { parseInput, ransonFields } from "@pluma/medcalc-presentation/forms/ranson-pancreatite";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={ransonFields}
        parseInput={parseInput}
        evaluateAsync={evaluateRanson}
        inputTitle="Valores para os critérios de Ranson"
        inputSubtitle="Adultos com pancreatite aguda não relacionada a cálculos biliares: informe admissão e as primeiras 48 horas."
        invalidReason="O escore completo requer todos os dados de admissão e das primeiras 48 horas; não presuma ausências."
      />
    </CalculatorCanvas>
  );
}
