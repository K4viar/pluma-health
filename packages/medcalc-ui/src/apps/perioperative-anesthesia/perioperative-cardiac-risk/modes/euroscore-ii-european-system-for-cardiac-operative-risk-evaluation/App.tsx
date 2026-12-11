import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateEuroscoreIi } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation/calculate";
import {
  parseInput,
  euroscoreIiFields,
} from "@pluma/medcalc-presentation/forms/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, euroscoreIiFields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateEuroscoreIi}
        inputTitle="Cirurgia cardíaca aberta adulta"
        inputSubtitle="EuroSCORE II para mortalidade hospitalar estimada."
      />
    </CalculatorCanvas>
  );
}
