import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateUceis } from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/gravidade-endoscopica-da-colite-ulcerativa-uceis/calculate";
import {
  parseInput,
  uceisFields,
} from "@pluma/medcalc-presentation/forms/gravidade-endoscopica-da-colite-ulcerativa-uceis";

export default function App({ meta }: CalculatorAppProps) {
  const displayFields = useLeanFormOptions(meta.id, uceisFields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateUceis}
        inputTitle="Achados endoscópicos"
        inputSubtitle="Classifique os três descritores na mesma área mais gravemente afetada do cólon."
      />
    </CalculatorCanvas>
  );
}
