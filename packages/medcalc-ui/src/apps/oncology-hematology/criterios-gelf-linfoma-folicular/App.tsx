import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateGelf } from "@pluma/medcalc-core/apps/oncology-hematology/criterios-gelf-linfoma-folicular/calculate";
import {
  parseInput,
  gelfFields,
} from "@pluma/medcalc-presentation/forms/criterios-gelf-linfoma-folicular";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={gelfFields}
        parseInput={parseInput}
        evaluateAsync={evaluateGelf}
        inputTitle="Critérios GELF"
        inputSubtitle="Marque os critérios GELF modificados pela ESMO 2021; um item positivo indica alta carga tumoral, não uma decisão automática de tratamento."
      />
    </CalculatorCanvas>
  );
}
