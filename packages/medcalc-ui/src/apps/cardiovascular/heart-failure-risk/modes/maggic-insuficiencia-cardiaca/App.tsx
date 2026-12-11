import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateMaggic } from "@pluma/medcalc-core/apps/cardiovascular/heart-failure-risk/modes/maggic-insuficiencia-cardiaca/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/maggic-insuficiencia-cardiaca";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateMaggic}
        inputTitle="Insuficiência cardíaca"
        inputSubtitle="Prognóstico ambulatorial na IC crônica, com qualquer fração de ejeção; não orienta terapia isoladamente."
      />
    </CalculatorCanvas>
  );
}
