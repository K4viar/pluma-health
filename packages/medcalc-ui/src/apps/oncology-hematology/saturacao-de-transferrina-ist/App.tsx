import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateTransferrinSaturation } from "@pluma/medcalc-core/apps/oncology-hematology/saturacao-de-transferrina-ist/calculate";
import {
  fields,
  parseInput,
} from "@pluma/medcalc-presentation/forms/saturacao-de-transferrina-ist";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateTransferrinSaturation}
        inputTitle="Painel de ferro"
        inputSubtitle="Use ferro sérico e CTLF/TIBC nas mesmas unidades; o IST isolado não define diagnóstico."
      />
    </CalculatorCanvas>
  );
}
