import type { CalculatorAppProps } from "../../../../../registry/contracts";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorNote,
  CalculatorStack,
  SimpleCalculatorApp,
  leanFormLoader,
  useLeanDescriptor,
  CalculatorLoadingInline,
} from "../../../../../shared/components/calculator/index";

import { evaluateOpioidConversion } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-opioides/calculate";
import {
  opioidFieldsFromSchema,
  parseInput,
} from "@pluma/medcalc-presentation/forms/conversao-de-opioides";

const loadOpioidDescriptor = leanFormLoader(opioidFieldsFromSchema);

export default function App({ meta }: CalculatorAppProps) {
  const descriptor = useLeanDescriptor(loadOpioidDescriptor, meta.id);
  const fields = descriptor.data;

  return (
    <CalculatorCanvas>
      {fields ? (
        <SimpleCalculatorApp
          meta={meta}
          fields={fields}
          parseInput={parseInput}
          evaluateAsync={evaluateOpioidConversion}
          inputTitle="MME"
          inputSubtitle="Estima exposição educativa: use mg/dia para as formulações usuais e mcg/h somente para fentanil transdérmico. Não prescreve nem converte dose para outro opioide."
        />
      ) : descriptor.status === "failed" ? (
        <CalculatorNote tone="danger">
          <CalculatorStack space="compact">
            <span role="alert">Não foi possível carregar as unidades da tabela CDC.</span>
            <CalculatorActionButton onClick={descriptor.retry}>
              Tentar novamente
            </CalculatorActionButton>
          </CalculatorStack>
        </CalculatorNote>
      ) : (
        <CalculatorNote tone="neutral">
          <CalculatorLoadingInline>Carregando tabela de opioides…</CalculatorLoadingInline>
        </CalculatorNote>
      )}
    </CalculatorCanvas>
  );
}
