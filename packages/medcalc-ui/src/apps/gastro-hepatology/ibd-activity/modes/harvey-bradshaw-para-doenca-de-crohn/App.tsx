import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateHarveyBradshaw } from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/harvey-bradshaw-para-doenca-de-crohn/calculate";
import {
  parseInput,
  harveyBradshawFields,
} from "@pluma/medcalc-presentation/forms/harvey-bradshaw-para-doenca-de-crohn";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={harveyBradshawFields}
        parseInput={parseInput}
        evaluateAsync={evaluateHarveyBradshaw}
        inputTitle="Atividade clínica"
        inputSubtitle="Bem-estar, dor abdominal e evacuações líquidas referem-se ao dia anterior; confirme também cada complicação."
      />
    </CalculatorCanvas>
  );
}
