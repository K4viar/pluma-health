import type { CalculatorAppProps } from "../../../registry/contracts";
import { CalculatorCanvas, SimpleCalculatorApp } from "../../../shared/components/calculator/index";

import { evaluateNews2 } from "@pluma/medcalc-core/apps/critical-care-sepsis/nacional-para-alerta-precoce-2-news-2/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/nacional-para-alerta-precoce-2-news-2";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateNews2}
        inputTitle="Sinais vitais"
        inputSubtitle="Resposta hospitalar para pessoas ≥16 anos, não gestantes. Use a Escala 2 somente com hipercapnia confirmada por gasometria e decisão documentada para alvo de SpO₂ 88-92%."
        invalidReason="Preencha todos os parâmetros. Se uma medida não puder ser obtida, não atribua zero: documente NEWS2 incompleto e siga o processo institucional."
      />
    </CalculatorCanvas>
  );
}
