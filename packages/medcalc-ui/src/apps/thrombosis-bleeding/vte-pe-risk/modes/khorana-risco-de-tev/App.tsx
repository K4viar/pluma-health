import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateKhorana } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/khorana-risco-de-tev/calculate";
import {
  parseInput,
  khoranaFields,
} from "@pluma/medcalc-presentation/forms/khorana-risco-de-tev";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={khoranaFields}
        parseInput={parseInput}
        evaluateAsync={evaluateKhorana}
        inputTitle="TEV em câncer"
        inputSubtitle="Use dados antes ou no início da quimioterapia ambulatorial."
      />
    </CalculatorCanvas>
  );
}
