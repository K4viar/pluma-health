import { useCallback } from "react";

import type { CalculatorAppProps } from "../../../registry/contracts";
import { type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorNote,
  CalculatorStack,
  SimpleCalculatorApp,
  leanFormLoader,
  useLeanDescriptor,
  CalculatorLoadingInline,
} from "../../../shared/components/calculator/index";

import { evaluateMalignantHyperthermia } from "@pluma/medcalc-core/apps/perioperative-anesthesia/hipertermia-maligna/calculate";
import {
  malignantHyperthermiaFieldsFromSchema,
  parseInput,
} from "@pluma/medcalc-presentation/forms/hipertermia-maligna";

const loadMalignantHyperthermiaDescriptor = leanFormLoader(malignantHyperthermiaFieldsFromSchema);

export default function App({ meta }: CalculatorAppProps) {
  const descriptor = useLeanDescriptor(loadMalignantHyperthermiaDescriptor, meta.id);
  const fields = descriptor.data;

  const parseForm = useCallback(
    (form: SimpleFormState) => parseInput(form, fields ?? []),
    [fields],
  );

  return (
    <CalculatorCanvas>
      {fields ? (
        <SimpleCalculatorApp
          meta={meta}
          fields={fields}
          parseInput={parseForm}
          evaluateAsync={evaluateMalignantHyperthermia}
          inputTitle="Achados de Larach"
          inputSubtitle="Escore de apoio retrospectivo para um evento perioperatório; história familiar/CK basal são apenas contexto de suscetibilidade. Não use a pontuação para decidir tratamento ou como teste genético."
        />
      ) : descriptor.status === "failed" ? (
        <CalculatorNote tone="danger">
          <CalculatorStack space="compact">
            <span role="alert">Não foi possível carregar os critérios de Larach.</span>
            <CalculatorActionButton onClick={descriptor.retry}>
              Tentar novamente
            </CalculatorActionButton>
          </CalculatorStack>
        </CalculatorNote>
      ) : (
        <CalculatorLoadingInline>Carregando os critérios de Larach…</CalculatorLoadingInline>
      )}
    </CalculatorCanvas>
  );
}
