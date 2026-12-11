import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateCamIcu } from "@pluma/medcalc-core/apps/critical-care-sepsis/sedation-delirium/modes/cam-icu-delirium/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/cam-icu-delirium";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCamIcu}
        inputTitle="Características CAM-ICU"
        inputSubtitle="Informe o RASS, a mudança aguda/flutuação e as contagens de erros dos testes padronizados."
        invalidReason="Informe todos os componentes aplicáveis. RASS -4 ou -5 deve resultar em não avaliável, nunca em CAM-ICU negativo."
      />
    </CalculatorCanvas>
  );
}
