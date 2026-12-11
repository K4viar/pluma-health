import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluatePasi } from "@pluma/medcalc-core/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-psoriase-pasi/calculate";
import {
  parseInput,
  pasiFields,
} from "@pluma/medcalc-presentation/forms/gravidade-da-psoriase-pasi";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, pasiFields);
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluatePasi}
        inputTitle="PASI"
        inputSubtitle="Gradue eritema, infiltração e descamação de 0–4 e escolha a faixa de área 0–6."
      />
    </CalculatorCanvas>
  );
}
