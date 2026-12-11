import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateHcmRiskScd } from "@pluma/medcalc-core/apps/cardiovascular/estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateHcmRiskScd}
        inputTitle="Preditores ESC"
        inputSubtitle="Prevenção primária em pessoas de 16–80 anos com CMH; o percentual ESC complementa, mas não substitui, a via brasileira por fatores de risco."
      />
    </CalculatorCanvas>
  );
}
