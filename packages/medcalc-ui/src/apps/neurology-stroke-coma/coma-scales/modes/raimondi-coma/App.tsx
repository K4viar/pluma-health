import { useCallback } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorNote,
  SimpleCalculatorApp,
  leanFormLoader,
  useLeanDescriptor,
  CalculatorLoadingInline,
} from "../../../../../shared/components/calculator/index";

import { evaluateRaimondiComa } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/raimondi-coma/calculate";
import {
  raimondiComaFieldsFromSchema,
  parseInput,
  raimondiComaFields,
} from "@pluma/medcalc-presentation/forms/raimondi-coma";

const loadRaimondiDescriptor = leanFormLoader(raimondiComaFieldsFromSchema);

export default function App({ meta }: CalculatorAppProps) {
  const descriptor = useLeanDescriptor(loadRaimondiDescriptor, meta.id);
  const fields = descriptor.data ?? raimondiComaFields;

  const parseForm = useCallback((form: SimpleFormState) => parseInput(form, fields), [fields]);

  return (
    <CalculatorCanvas>
      {descriptor.status === "failed" ? (
        <CalculatorNote tone="warning">
          <span role="alert">Não foi possível carregar as opções de Raimondi.</span>{" "}
          <CalculatorActionButton onClick={descriptor.retry}>
            Tentar novamente
          </CalculatorActionButton>
        </CalculatorNote>
      ) : descriptor.status === "loading" ? (
        <CalculatorNote tone="neutral">
          <CalculatorLoadingInline>Carregando as opções de Raimondi…</CalculatorLoadingInline>
        </CalculatorNote>
      ) : null}
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        parseInput={parseForm}
        evaluateAsync={evaluateRaimondiComa}
        inputTitle="Componentes da escala"
        inputSubtitle="Somente TCE fechado em crianças de 1–36 meses, a população retrospectiva do estudo original."
        invalidReason="Confirme idade/população e selecione os três componentes; use NT se algum não puder ser testado."
      />
    </CalculatorCanvas>
  );
}
