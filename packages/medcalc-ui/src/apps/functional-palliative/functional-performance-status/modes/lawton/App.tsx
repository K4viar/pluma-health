import { useCallback } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorEmptyState,
  SimpleCalculatorApp,
  leanFormLoader,
  useLeanDescriptor,
} from "../../../../../shared/components/calculator/index";

import { evaluateLawton } from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/lawton/calculate";
import { lawtonFieldsFromSchema, parseInput } from "@pluma/medcalc-presentation/forms/lawton";

const loadLawtonDescriptor = leanFormLoader(lawtonFieldsFromSchema);

export default function App({ meta }: CalculatorAppProps) {
  const descriptor = useLeanDescriptor(loadLawtonDescriptor, meta.id);
  const fields = descriptor.data;

  const parseForm = useCallback(
    (values: SimpleFormState) => parseInput(values, fields ?? []),
    [fields],
  );

  return (
    <CalculatorCanvas>
      {descriptor.status === "loading" ? (
        <CalculatorEmptyState title={calculatorEmptyStateTitle} />
      ) : descriptor.status === "failed" || !fields ? (
        <CalculatorEmptyState
          title={calculatorEmptyStateTitle2}
          action={
            <CalculatorActionButton onClick={descriptor.retry}>
              Tentar novamente
            </CalculatorActionButton>
          }
        />
      ) : (
        <SimpleCalculatorApp
          meta={meta}
          fields={fields}
          parseInput={parseForm}
          evaluateAsync={evaluateLawton}
          inputTitle="Atividades instrumentais"
          inputSubtitle="Selecione o maior nível funcional em cada domínio. A versão moderna avalia os 8 domínios para todas as pessoas."
        />
      )}
    </CalculatorCanvas>
  );
}

const calculatorEmptyStateTitle = <output>Carregando os domínios de Lawton…</output>;
const calculatorEmptyStateTitle2 = (
  <span role="alert">Não foi possível carregar os domínios de Lawton.</span>
);
