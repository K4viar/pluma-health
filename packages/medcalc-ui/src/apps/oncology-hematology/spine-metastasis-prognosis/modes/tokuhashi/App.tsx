import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateTokuhashi } from "@pluma/medcalc-core/apps/oncology-hematology/spine-metastasis-prognosis/modes/tokuhashi/calculate";
import { parseInput, tokuhashiFields } from "@pluma/medcalc-presentation/forms/tokuhashi";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, tokuhashiFields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateTokuhashi}
        inputTitle="Metástase vertebral"
        inputSubtitle="Tokuhashi revisado para estimativa prognóstica histórica; não substitui avaliação oncológica e da coluna."
      />
    </CalculatorCanvas>
  );
}
