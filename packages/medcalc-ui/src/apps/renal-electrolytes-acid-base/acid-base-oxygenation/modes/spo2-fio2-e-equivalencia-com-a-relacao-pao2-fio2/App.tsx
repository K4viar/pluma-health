import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  CalculatorStack,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateSpo2Fio2 } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2/calculate";
import {
  parseInput,
  fields,
} from "@pluma/medcalc-presentation/forms/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <CalculatorStack space="comfortable">
        <CalculatorNote title="Brasil e Definição Global" tone="info">
          A AMIB/SBPT exibe as bandas de S/F na tabela atual. O consenso global, porém, considera
          formal a estratificação de gravidade apenas em intubados com PEEP ≥5 cmH2O; fora desse
          cenário, mostramos as bandas somente como referência numérica.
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
          evaluateAsync={evaluateSpo2Fio2}
          inputTitle="Oximetria"
          inputSubtitle="Calcula S/F, aplica correção opcional de altitude e estima P/F apenas dentro do domínio de Rice."
        />
      </CalculatorStack>
    </CalculatorCanvas>
  );
}
