import type { CalculatorAppProps } from "../../../registry/contracts";
import {
  CalculatorCanvas,
  SimpleCalculatorApp,
  leanFormLoader,
  useLeanDescriptor,
} from "../../../shared/components/calculator/index";

import { evaluateRodwellSepsis } from "@pluma/medcalc-core/apps/neonatal-pediatrics/rodwell-sepse-neonatal/calculate";
import {
  rodwellSepsisFieldsFromSchema,
  parseInput,
  rodwellSepsisFields,
} from "@pluma/medcalc-presentation/forms/rodwell-sepse-neonatal";

const loadRodwellDescriptor = leanFormLoader(rodwellSepsisFieldsFromSchema);

export default function App({ meta }: CalculatorAppProps) {
  const descriptor = useLeanDescriptor(loadRodwellDescriptor, meta.id);
  const fields = descriptor.data ?? rodwellSepsisFields;

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseInput}
        evaluateAsync={evaluateRodwellSepsis}
        inputTitle="Critérios hematológicos"
        inputSubtitle="Selecione apenas achados avaliáveis no hemograma diferencial do recém-nascido; use faixas por peso e hora de vida. O resultado é apoio à triagem, não diagnóstico."
        invalidReason="Selecione uma classificação válida para cada critério hematológico."
      />
    </CalculatorCanvas>
  );
}
