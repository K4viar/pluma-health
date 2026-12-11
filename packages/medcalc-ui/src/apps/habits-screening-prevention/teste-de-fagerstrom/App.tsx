import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  SimpleCalculatorApp,
} from "../../../shared/components/calculator/index";

import { evaluateFagerstrom } from "@pluma/medcalc-core/apps/habits-screening-prevention/teste-de-fagerstrom/calculate";
import {
  parseInput,
  fagerstromFields,
} from "@pluma/medcalc-presentation/forms/teste-de-fagerstrom";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <CalculatorNote title="Escopo e limites do FTND" tone="info">
        Responda pelo padrão atual de cigarro combustível. O aplicativo segue o FTND original e
        inclui ≤10 e ≥31 cigarros por dia. A página Teste de Fagerström do INCA, atualizada em
        13/04/2026, usa limites abertos que deixam 10 e 31 sem categoria. O resultado é uma triagem,
        não um diagnóstico; em adolescentes, ex-fumantes ou usuários de vape, tabaco sem combustão
        ou outros produtos, faça avaliação específica.
      </CalculatorNote>
      <SimpleCalculatorApp
        meta={meta}
        fields={fagerstromFields}
        parseInput={parseInput}
        evaluateAsync={evaluateFagerstrom}
        inputTitle="Dependência nicotínica"
        inputSubtitle="Selecione uma resposta em cada item; use o padrão atual de fumantes adultos de cigarros."
      />
    </CalculatorCanvas>
  );
}
