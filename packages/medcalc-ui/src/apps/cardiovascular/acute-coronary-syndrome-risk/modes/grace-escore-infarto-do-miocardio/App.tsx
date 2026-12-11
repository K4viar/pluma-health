import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../../../shared/components/calculator/index";

import { evaluateGrace } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/grace-escore-infarto-do-miocardio/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/grace-escore-infarto-do-miocardio";

export default function App({ meta }: CalculatorAppProps) {
  const displayFields = useLeanFormOptions(meta.id, fields);

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={displayFields}
        parseInput={parseInput}
        evaluateAsync={evaluateGrace}
        inputTitle="SCA na admissão"
        inputSubtitle="GRACE intrahospitalar inicial para síndrome coronariana aguda."
      />
    </CalculatorCanvas>
  );
}
