import { DotCircle } from "@medsuite/ui";
import { useCallback } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import type {
  ClinicalEvaluateOptions,
  ClinicalEvaluation,
  SimpleCalculatorResult,
} from "@medsuite/medcalc-core/shared/clinical/index";

import { CalculatorActionButton } from "./CalculatorActionButton";
import { CalculatorCanvas } from "./CalculatorCanvas";
import { CalculatorEmptyState } from "./CalculatorEmptyState";
import type { FormInputResult } from "@medsuite/medcalc-presentation";
import {
  questionnaireFieldsFromSchema,
  type LeanQuestionnaireField,
} from "@medsuite/medcalc-presentation";
import { getLeanCalculatorSpec } from "@medsuite/medcalc-core/shared/clinical/index";
import { SimpleCalculatorApp } from "./SimpleCalculatorApp";
import type { SimpleFormState } from "@medsuite/medcalc-presentation";
import { useLeanDescriptor } from "./useLeanDescriptor";

async function loadLeanQuestionnaireFields(id: string, options?: ClinicalEvaluateOptions) {
  const descriptor = await getLeanCalculatorSpec(id, options);
  return questionnaireFieldsFromSchema(descriptor?.inputSchema);
}

type QuestionnaireProps<TInput> = CalculatorAppProps & {
  evaluateAsync: (
    input: TInput,
    options?: ClinicalEvaluateOptions,
  ) => Promise<ClinicalEvaluation<SimpleCalculatorResult>>;
  inputSubtitle: string;
  parseInput: (
    form: SimpleFormState,
    fields: readonly LeanQuestionnaireField[],
  ) => FormInputResult<TInput>;
};

const emptyFields: LeanQuestionnaireField[] = [];

export function LeanQuestionnaireApp<TInput>({
  meta,
  evaluateAsync,
  inputSubtitle,
  parseInput,
}: QuestionnaireProps<TInput>) {
  const descriptor = useLeanDescriptor(loadLeanQuestionnaireFields, meta.id);
  const fields = descriptor.data ?? emptyFields;
  const parseForm = useCallback(
    (form: SimpleFormState) => parseInput(form, fields),
    [fields, parseInput],
  );

  return (
    <CalculatorCanvas>
      {descriptor.status === "failed" ? (
        <CalculatorEmptyState
          title={<span role="alert">Não foi possível carregar as perguntas de {meta.name}.</span>}
          action={
            <CalculatorActionButton onClick={descriptor.retry}>
              Tentar novamente
            </CalculatorActionButton>
          }
        />
      ) : !descriptor.data ? (
        <CalculatorEmptyState
          title={
            <output className="inline-flex items-center justify-center gap-2">
              <DotCircle animation="load" size={20} decorative className="text-clinical-primary" />
              <span>Carregando as perguntas de {meta.name}…</span>
            </output>
          }
        />
      ) : (
        <SimpleCalculatorApp
          meta={meta}
          fields={fields}
          parseInput={parseForm}
          evaluateAsync={evaluateAsync}
          inputTitle={meta.name}
          inputSubtitle={inputSubtitle}
        />
      )}
    </CalculatorCanvas>
  );
}
