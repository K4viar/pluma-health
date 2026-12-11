import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluatePpi } from "@pluma/medcalc-core/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-ppi/calculate";
import {
  parseInput,
  ppiFields,
} from "@pluma/medcalc-presentation/forms/prognostico-paliativo-ppi";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, ppiFields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluatePpi}
        inputTitle="Prognóstico paliativo"
        inputSubtitle="Informe PPS por faixa, ingesta e sintomas; classifique explicitamente o delirium e sua exclusão medicamentosa reversível. O resultado é apoio prognóstico populacional, não conduta isolada."
      />
    </CalculatorCanvas>
  );
}
