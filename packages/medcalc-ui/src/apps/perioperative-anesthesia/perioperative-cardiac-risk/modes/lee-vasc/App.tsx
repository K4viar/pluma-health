import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  leanFormLoader,
  useLeanDescriptor,
} from "../../../../../shared/components/calculator/index";

import { evaluateLeeVasc } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee-vasc/calculate";
import {
  parseInput,
  leeVascFields,
  leeVascFieldHelpFromSchema,
} from "@pluma/medcalc-presentation/forms/lee-vasc";

const loadLeeVascDescriptor = leanFormLoader(leeVascFieldHelpFromSchema);

export default function App({ meta }: CalculatorAppProps) {
  const descriptor = useLeanDescriptor(loadLeeVascDescriptor, meta.id);
  const displayFields = descriptor.data ?? leeVascFields;

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateLeeVasc}
        inputTitle="Preditores VSG-CRI"
        inputSubtitle="Cirurgia vascular arterial não emergencial (CEA, bypass, EVAR ou AAA aberto)."
      />
    </CalculatorCanvas>
  );
}
