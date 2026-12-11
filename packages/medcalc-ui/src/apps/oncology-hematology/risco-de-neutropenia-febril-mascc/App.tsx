import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  CalculatorNote,
  SimpleCalculatorApp,
  useLeanFormOptions,
} from "../../../shared/components/calculator/index";

import { evaluateMascc } from "@pluma/medcalc-core/apps/oncology-hematology/risco-de-neutropenia-febril-mascc/calculate";
import {
  parseInput,
  masccFields,
} from "@pluma/medcalc-presentation/forms/risco-de-neutropenia-febril-mascc";

export default function App({ meta }: CalculatorAppProps) {
  const fields = useLeanFormOptions(meta.id, masccFields);

  return (
    <CalculatorCanvas>
      <CalculatorNote title="Nota clínica" tone="info">
        O MASCC é uma estratificação de risco para adultos com neutropenia febril. Pontuação ≥21
        indica baixo risco de complicações graves, mas não autoriza, isoladamente, tratamento oral
        ou ambulatorial: confirme estabilidade hemodinâmica, ausência de falência orgânica, duração
        esperada da neutropenia, foco infeccioso e condições de acompanhamento conforme protocolo
        local. A carga da neutropenia febril é uma impressão clínica geral do episódio; escolha
        apenas uma categoria (sem/leve, moderada ou grave/moribundo), sem somar categorias.
      </CalculatorNote>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateMascc}
        inputTitle="Critérios MASCC"
        inputSubtitle="Uso validado em adultos: informe a idade e os critérios favoráveis no episódio de neutropenia febril."
      />
    </CalculatorCanvas>
  );
}
