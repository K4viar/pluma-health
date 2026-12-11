import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateLille } from "@pluma/medcalc-core/apps/gastro-hepatology/alcoholic-hepatitis-risk/modes/modelo-de-risco-de-lille/calculate";
import {
  parseInput,
  lilleFields,
} from "@pluma/medcalc-presentation/forms/modelo-de-risco-de-lille";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={lilleFields}
        parseInput={parseInput}
        evaluateAsync={evaluateLille}
        inputTitle="Hepatite associada ao álcool grave"
        inputSubtitle="Modelo de Lille no D7 original ou D4 alternativo, com unidades laboratoriais habituais no Brasil."
        invalidReason="Selecione D4 ou D7 e preencha explicitamente todos os dados do D0 e da reavaliação."
      />
    </CalculatorCanvas>
  );
}
