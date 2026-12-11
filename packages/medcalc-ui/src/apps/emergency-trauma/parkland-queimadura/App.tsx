import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../shared/components/calculator/index";

import { evaluateParkland } from "@pluma/medcalc-core/apps/emergency-trauma/parkland-queimadura/calculate";
import {
  parseInput,
  parklandFields,
} from "@pluma/medcalc-presentation/forms/parkland-queimadura";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, parklandFields);
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateParkland}
        inputTitle="Queimadura em adulto"
        inputSubtitle="Escolha explicitamente o protocolo e informe %SCQ, peso e tempo desde o evento."
        invalidReason="Selecione protocolo, idade, comorbidades e todos os dados da queimadura."
      />
    </CalculatorCanvas>
  );
}
