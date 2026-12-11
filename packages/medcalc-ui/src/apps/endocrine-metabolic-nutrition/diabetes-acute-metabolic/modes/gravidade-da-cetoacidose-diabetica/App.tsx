import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateDkaSeverity } from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/gravidade-da-cetoacidose-diabetica/calculate";
import {
  parseInput,
  dkaSeverityFields,
} from "@pluma/medcalc-presentation/forms/gravidade-da-cetoacidose-diabetica";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={dkaSeverityFields}
        parseInput={parseInput}
        evaluateAsync={evaluateDkaSeverity}
        inputTitle="Diagnóstico e gravidade inicial"
        inputSubtitle="Via internacional de 2024 para adultos: confirme D/K/A e classifique pelo pior marcador. Não aplique à pediatria; gestação, uso de SGLT2 e doença crítica exigem protocolo específico. No Brasil, confronte a SBD e o protocolo local."
        invalidReason="Preencha todos os critérios diagnósticos e marcadores de gravidade."
      />
    </CalculatorCanvas>
  );
}
