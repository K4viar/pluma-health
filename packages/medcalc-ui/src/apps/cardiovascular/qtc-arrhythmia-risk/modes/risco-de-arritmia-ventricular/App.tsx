import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateVentricularArrhythmiaRisk } from "@pluma/medcalc-core/apps/cardiovascular/qtc-arrhythmia-risk/modes/risco-de-arritmia-ventricular/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/risco-de-arritmia-ventricular";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateVentricularArrhythmiaRisk}
        inputTitle="Fatores para prolongamento do QTc"
        inputSubtitle="Escore de Tisdale na população hospitalar cardíaca em que foi validado."
        invalidReason="Preencha todos os dados; respostas não selecionadas não são tratadas como ausência do fator."
      />
    </CalculatorCanvas>
  );
}
