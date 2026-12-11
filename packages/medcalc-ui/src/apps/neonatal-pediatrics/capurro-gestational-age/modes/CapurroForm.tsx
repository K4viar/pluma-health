import { useCallback } from "react";

import type { CalculatorAppProps } from "../../../../registry/contracts";
import {
  type ClinicalEvaluateOptions,
  type ClinicalEvaluation,
  type SimpleCalculatorResult,
} from "@pluma/medcalc-core/shared/clinical/index";
import { type SimpleCalculatorField, type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorEmptyState,
  SimpleCalculatorApp,
  useLeanDescriptor,
} from "../../../../shared/components/calculator/index";
import type { FormInputResult } from "@pluma/medcalc-presentation";

import type { CapurroFormDefinition } from "@pluma/medcalc-presentation/forms/capurroFormDefinition";

type CapurroFormProps<TInput> = CalculatorAppProps & {
  inputTitle: string;
  loadDefinition: (options?: ClinicalEvaluateOptions) => Promise<CapurroFormDefinition>;
  parseInput: (
    form: SimpleFormState,
    fields: readonly SimpleCalculatorField[],
  ) => FormInputResult<TInput>;
  evaluate: (
    input: TInput,
    options?: ClinicalEvaluateOptions,
  ) => Promise<ClinicalEvaluation<SimpleCalculatorResult>>;
};

export function CapurroForm<TInput>({
  meta,
  inputTitle,
  loadDefinition,
  parseInput,
  evaluate,
}: CapurroFormProps<TInput>) {
  const load = useCallback(
    (_calculatorId: string, options?: ClinicalEvaluateOptions) => loadDefinition(options),
    [loadDefinition],
  );
  const descriptor = useLeanDescriptor(load, meta.id);
  const definition = descriptor.data;

  const parseForm = useCallback(
    (form: SimpleFormState) => parseInput(form, definition ? definition.fields : []),
    [definition, parseInput],
  );

  return (
    <CalculatorCanvas>
      {descriptor.status === "failed" ? (
        <CalculatorEmptyState
          title={calculatorEmptyStateTitle}
          action={
            <CalculatorActionButton onClick={descriptor.retry}>
              Tentar novamente
            </CalculatorActionButton>
          }
        />
      ) : !definition ? (
        <CalculatorEmptyState title={calculatorEmptyStateTitle2} />
      ) : (
        <SimpleCalculatorApp
          meta={meta}
          fields={definition.fields}
          parseInput={parseForm}
          evaluateAsync={evaluate}
          inputTitle={inputTitle}
          inputSubtitle={definition.subtitle}
        />
      )}
    </CalculatorCanvas>
  );
}

const calculatorEmptyStateTitle = (
  <span role="alert">Não foi possível carregar as opções de Capurro.</span>
);
const calculatorEmptyStateTitle2 = <output>Carregando as opções de Capurro…</output>;
