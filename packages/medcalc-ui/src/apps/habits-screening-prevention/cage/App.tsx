import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  SimpleCalculatorApp,
} from "../../../shared/components/calculator/index";

import { evaluateCage } from "@pluma/medcalc-core/apps/habits-screening-prevention/cage/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/cage";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <CalculatorNote title="Uso e limites do CAGE" tone="info">
        O CAGE é um rastreio breve de consequências relacionadas ao álcool; um resultado positivo
        não confirma transtorno por uso de álcool, e um resultado não positivo não exclui uso de
        risco. Para rastreio universal de adultos, a Linha de Cuidado do Ministério da Saúde prefere
        o AUDIT-3, que avalia frequência e quantidade.
      </CalculatorNote>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateCage}
        inputTitle="Triagem CAGE"
        inputSubtitle="Responda sim ou não a cada pergunta; não deixe itens sem resposta."
      />
    </CalculatorCanvas>
  );
}
