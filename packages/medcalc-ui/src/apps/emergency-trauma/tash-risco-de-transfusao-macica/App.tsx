import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateTash } from "@pluma/medcalc-core/apps/emergency-trauma/tash-risco-de-transfusao-macica/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/tash-risco-de-transfusao-macica";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateTash}
        inputTitle="Trauma e hemorragia"
        inputSubtitle="TASH original para trauma grave (dados da admissão, idealmente nos primeiros 15 minutos). Não atrase controle de hemorragia ou ativação do protocolo institucional para obter o escore."
      />
    </CalculatorCanvas>
  );
}
