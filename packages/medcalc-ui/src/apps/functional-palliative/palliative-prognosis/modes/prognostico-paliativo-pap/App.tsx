import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluatePap } from "@pluma/medcalc-core/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-pap/calculate";
import {
  parseInput,
  papFields,
} from "@pluma/medcalc-presentation/forms/prognostico-paliativo-pap";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, papFields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluatePap}
        inputTitle="PaP"
        inputSubtitle="Predição populacional de sobrevida em 30 dias no câncer avançado; use para comunicação, não como conduta isolada."
      />
    </CalculatorCanvas>
  );
}
