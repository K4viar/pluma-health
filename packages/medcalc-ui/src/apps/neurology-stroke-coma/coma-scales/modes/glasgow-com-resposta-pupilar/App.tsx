import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateGcsp } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-com-resposta-pupilar/calculate";
import {
  parseInput,
  gcspFields,
} from "@pluma/medcalc-presentation/forms/glasgow-com-resposta-pupilar";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={gcspFields}
        parseInput={parseInput}
        evaluateAsync={evaluateGcsp}
        inputTitle="GCS e pupilas"
        inputSubtitle="Índice prognóstico para adultos com TCE: subtraia o PRS apenas quando GCS e pupilas forem testáveis."
        invalidReason="Confirme a população de uso e selecione GCS e reatividade pupilar; qualquer item NT permanece sem total."
      />
    </CalculatorCanvas>
  );
}
