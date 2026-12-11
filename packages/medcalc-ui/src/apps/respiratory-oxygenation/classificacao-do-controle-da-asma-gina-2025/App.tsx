import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateAsthmaControl } from "@pluma/medcalc-core/apps/respiratory-oxygenation/classificacao-do-controle-da-asma-gina-2025/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/classificacao-do-controle-da-asma-gina-2025";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateAsthmaControl}
        inputTitle="Controle atual (≥6 anos)"
        inputSubtitle="Informe a idade e responda explicitamente aos critérios das últimas 4 semanas."
      />
    </CalculatorCanvas>
  );
}
