import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateRIss } from "@pluma/medcalc-core/apps/oncology-hematology/prognostico-no-mieloma-multiplo-r-iss/calculate";
import {
  parseInput,
  rIssFields,
} from "@pluma/medcalc-presentation/forms/prognostico-no-mieloma-multiplo-r-iss";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={rIssFields}
        parseInput={parseInput}
        evaluateAsync={evaluateRIss}
        inputTitle="Estadiamento inicial"
        inputSubtitle="R-ISS clássico para mieloma múltiplo recém-diagnosticado: ISS, LDH e FISH. O R2-ISS não é calculado nesta tela."
      />
    </CalculatorCanvas>
  );
}
