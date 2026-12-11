import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../shared/components/calculator/index";

import { evaluateCiwaAr } from "@pluma/medcalc-core/apps/critical-care-sepsis/ciwa-ar/calculate";
import { fields, parseInput } from "@pluma/medcalc-presentation/forms/ciwa-ar";

export default function App({ meta }: CalculatorAppProps) {
  const displayFields = useLeanFormOptions(meta.id, fields);
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateCiwaAr}
        inputSubtitle="Avalie a aplicabilidade e selecione a melhor descrição de cada item."
      />
    </CalculatorCanvas>
  );
}
