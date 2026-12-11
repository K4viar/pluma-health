import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateSimplifiedPesi } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/pesi-simplificado-gravidade-do-tep/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/pesi-simplificado-gravidade-do-tep";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateSimplifiedPesi}
        inputTitle="TEP agudo"
        inputSubtitle="Informe os seis critérios do PESI simplificado."
      />
    </CalculatorCanvas>
  );
}
