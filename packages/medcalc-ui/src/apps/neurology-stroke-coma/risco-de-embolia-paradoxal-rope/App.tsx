import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../shared/components/calculator/index";

import { evaluateRope } from "@pluma/medcalc-core/apps/neurology-stroke-coma/risco-de-embolia-paradoxal-rope/calculate";
import {
  parseInput,
  ropeFields,
} from "@pluma/medcalc-presentation/forms/risco-de-embolia-paradoxal-rope";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, ropeFields);
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateRope}
        inputTitle="AVC criptogênico com PFO"
        inputSubtitle="Calcule RoPE e a classificação PASCAL resumida."
      />
    </CalculatorCanvas>
  );
}
