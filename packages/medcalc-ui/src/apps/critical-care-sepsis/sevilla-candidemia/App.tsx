import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateSeville } from "@pluma/medcalc-core/apps/critical-care-sepsis/sevilla-candidemia/calculate";
import { parseInput, sevilleFields } from "@pluma/medcalc-presentation/forms/sevilla-candidemia";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={sevilleFields}
        parseInput={parseInput}
        evaluateAsync={evaluateSeville}
        inputTitle="Critérios de Sevilla"
        inputSubtitle="Classificação histórica, construída por consenso e não validada prospectivamente, para adultos críticos não neutropênicos; não é gatilho terapêutico."
        invalidReason="Selecione explicitamente todos os critérios; respostas ausentes não são presumidas como negativas."
      />
    </CalculatorCanvas>
  );
}
