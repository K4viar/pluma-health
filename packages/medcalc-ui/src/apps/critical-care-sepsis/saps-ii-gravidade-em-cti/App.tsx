import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../shared/components/calculator/index";

import { evaluateSapsIi } from "@pluma/medcalc-core/apps/critical-care-sepsis/saps-ii-gravidade-em-cti/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/saps-ii-gravidade-em-cti";

export default function App({ meta }: CalculatorAppProps) {
  const displayFields = useLeanFormOptions(meta.id, fields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateSapsIi}
        inputTitle="Primeiras 24 h de UTI"
        inputSubtitle="Use o pior valor de cada variável nas primeiras 24 h e o Glasgow confiável anterior à sedação/paralisia."
        invalidReason="Preencha todos os parâmetros obrigatórios. Não presuma valor normal para dado ausente; se houve ventilação mecânica ou CPAP, informe também PaO2/FiO2."
      />
    </CalculatorCanvas>
  );
}
