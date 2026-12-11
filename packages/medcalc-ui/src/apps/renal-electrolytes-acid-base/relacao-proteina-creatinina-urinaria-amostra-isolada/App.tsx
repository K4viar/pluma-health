import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  CalculatorStack,
  SimpleCalculatorApp,
} from "../../../shared/components/calculator/index";

import { evaluateUrineProteinCreatinine } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/relacao-proteina-creatinina-urinaria-amostra-isolada/calculate";
import {
  fields,
  parseInput,
} from "@pluma/medcalc-presentation/forms/relacao-proteina-creatinina-urinaria-amostra-isolada";

export default function App({ meta }: CalculatorAppProps) {
  return (
    <CalculatorCanvas>
      <CalculatorStack>
        <CalculatorNote title="RPC mede proteína total; para DRC, prefira RAC" tone="info">
          A KDIGO 2024 e a SBN recomendam a relação albumina/creatinina para rastrear a DRC em
          adultos. As faixas de RPC seguem a Tabela 3 da SBN de 2026. A RPC é indicada quando a
          pergunta clínica exige medir proteína urinária total.
        </CalculatorNote>
        <SimpleCalculatorApp
          meta={meta}
          fields={fields}
          parseInput={parseInput}
          evaluateAsync={evaluateUrineProteinCreatinine}
          inputTitle="Amostra urinária isolada"
          inputSubtitle="Use proteína e creatinina urinárias em mg/dL da mesma amostra."
        />
      </CalculatorStack>
    </CalculatorCanvas>
  );
}
