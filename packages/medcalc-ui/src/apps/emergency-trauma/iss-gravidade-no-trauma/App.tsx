import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateIss } from "@pluma/medcalc-core/apps/emergency-trauma/iss-gravidade-no-trauma/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/iss-gravidade-no-trauma";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateIss}
        inputTitle="Maiores severidades AIS por região"
        inputSubtitle="Informe o maior AIS já codificado em cada uma das seis regiões ISS. Não use AIS 0 para uma região não avaliada."
        invalidReason="Selecione o AIS 0–6 nas seis regiões para calcular; uma região não avaliada não deve ser substituída por AIS 0."
      />
    </CalculatorCanvas>
  );
}
