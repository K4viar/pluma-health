import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateAdultBodySize } from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/imc-e-superficie-corporal/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/imc-e-superficie-corporal";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateAdultBodySize}
        inputTitle="Medidas corporais"
        inputSubtitle="Para adultos com 20 anos ou mais: a idade seleciona a referência do IMC; informe altura em centímetros e peso em quilogramas."
      />
    </CalculatorCanvas>
  );
}
