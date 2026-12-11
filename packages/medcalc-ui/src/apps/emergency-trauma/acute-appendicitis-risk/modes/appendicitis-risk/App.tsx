import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateAppendicitisRisk } from "@pluma/medcalc-core/apps/emergency-trauma/acute-appendicitis-risk/modes/appendicitis-risk/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/appendicitis-risk";

export default function App({ meta }: CalculatorAppProps) {
  const displayFields = useLeanFormOptions(meta.id, fields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateAppendicitisRisk}
        inputTitle="AIR Score — sete domínios"
        inputSubtitle="Validado prospectivamente em pacientes com suspeita de apendicite com mais de 5 anos. Em crianças, gestantes e adultos, use como apoio à avaliação e não como diagnóstico isolado."
        invalidReason="Responda os achados clínicos e informe temperatura, neutrófilos, leucócitos e PCR para calcular."
      />
    </CalculatorCanvas>
  );
}
