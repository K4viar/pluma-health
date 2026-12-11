import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateTomita } from "@pluma/medcalc-core/apps/oncology-hematology/spine-metastasis-prognosis/modes/tomita/calculate";
import { parseInput, tomitaFields } from "@pluma/medcalc-presentation/forms/tomita";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, tomitaFields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateTomita}
        inputTitle="Metástase vertebral"
        inputSubtitle="Tomita histórico para prognóstico e estratégia em metástases da coluna; não é indicação cirúrgica isolada."
      />
    </CalculatorCanvas>
  );
}
