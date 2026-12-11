import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateRsiDosing } from "@pluma/medcalc-core/apps/perioperative-anesthesia/doses-para-sequencia-rapida-de-iot/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/doses-para-sequencia-rapida-de-iot";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateRsiDosing}
        inputTitle="Dados para cálculo"
        inputSubtitle="Para adultos. Escolha o medicamento e informe o peso que seu protocolo indica para ele. O resultado mostra a dose IV em mg."
        invalidReason="Revise idade, peso, base do peso e a confirmação de indicação/preparo da RSI."
      />
    </CalculatorCanvas>
  );
}
