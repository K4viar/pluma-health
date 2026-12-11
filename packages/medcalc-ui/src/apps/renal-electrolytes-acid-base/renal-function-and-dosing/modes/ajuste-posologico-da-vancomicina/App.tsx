import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateVancomycinAdjustment } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/ajuste-posologico-da-vancomicina/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/ajuste-posologico-da-vancomicina";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateVancomycinAdjustment}
        inputTitle="AUC atual"
        inputSubtitle="Projeção adulta a partir de AUC24 confiável e depuração estável; requer validação farmacocinética."
      />
    </CalculatorCanvas>
  );
}
