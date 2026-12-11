import { useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateKdigoCkd } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-ckd/calculate";
import { fields, parseInput } from "@pluma/medcalc-presentation/forms/kdigo-ckd";

export default function App({ meta }: CalculatorAppProps) {
  const [form, setForm] = useState<SimpleFormState>({});
  const values = {
    ...form,
    egfrSource:
      form["egfrSource"] ??
      (form["indexedEgfr"] === undefined && form["serumCreatinineMgDl"] ? "ckd-epi" : "entered"),
  };
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        formState={{ values, setValues: setForm }}
        parseInput={parseInput}
        evaluateAsync={evaluateKdigoCkd}
        inputSubtitle="Informe a TFGe indexada, a RAC e a evidência de cronicidade disponíveis."
      />
    </CalculatorCanvas>
  );
}
