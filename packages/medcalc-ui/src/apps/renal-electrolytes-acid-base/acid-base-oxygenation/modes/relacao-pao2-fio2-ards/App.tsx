import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  CalculatorStack,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluatePao2Fio2 } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/relacao-pao2-fio2-ards/calculate";
import { parseInput, fields } from "@pluma/medcalc-presentation/forms/relacao-pao2-fio2-ards";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <CalculatorStack space="comfortable">
        <CalculatorNote title="Definição Global adotada no Brasil" tone="info">
          A AMIB/SBPT adota a Definição Global de SARA. As faixas leve, moderada e grave são formais
          para pacientes intubados com PEEP ≥5 cmH2O; em não intubados, P/F ≤300 é apenas um
          componente diagnóstico sob suporte respiratório qualificado.
        </CalculatorNote>
        <CalculatorNote title="Divergência na correção de altitude" tone="warning">
          Acima de 1.000 m, a AMIB/SBPT divide a medida pela FiO2 ajustada. A Definição Global
          multiplica a razão pela pressão local dividida por 760. O resultado principal segue a
          AMIB/SBPT. As medidas mostram também o valor internacional e a faixa correspondente.
        </CalculatorNote>
        <SimpleCalculatorApp
          meta={meta}
          fields={fields}
          parseInput={parseInput}
          evaluateAsync={evaluatePao2Fio2}
          inputTitle="Oxigenação"
          inputSubtitle="Calcula P/F, aplica correção opcional de altitude e mostra as faixas atuais de oxigenação da SARA."
        />
      </CalculatorStack>
    </CalculatorCanvas>
  );
}
