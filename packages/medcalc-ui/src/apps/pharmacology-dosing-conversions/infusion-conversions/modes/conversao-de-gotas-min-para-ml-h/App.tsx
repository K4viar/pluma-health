import { useCallback, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorCanvas,
  CalculatorEmptyState,
  CalculatorSegmentedControl,
  CalculatorStack,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateDropsConversion } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-de-gotas-min-para-ml-h/calculate";
import {
  parseInput,
  conversionDirectionItems,
  getConversionFields,
} from "@pluma/medcalc-presentation/forms/conversao-de-gotas-min-para-ml-h";
import type { DropsConversionMode } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-de-gotas-min-para-ml-h/schema";

export default function App({ meta }: CalculatorAppProps) {
  const [direction, setDirection] = useState<DropsConversionMode | null>(null);
  const [formValues, setFormValues] = useState<SimpleFormState>({});

  const parseForm = useCallback(
    (form: SimpleFormState) => parseInput({ ...form, mode: direction ?? undefined }),
    [direction],
  );

  return (
    <CalculatorCanvas>
      <CalculatorStack>
        <CalculatorSegmentedControl
          aria-label="Direção da conversão"
          items={conversionDirectionItems}
          value={direction}
          onChange={(nextDirection) => {
            if (nextDirection === direction) return;
            setFormValues((values) => ({ ...values, dropsPerMinute: "", mlPerHour: "" }));
            setDirection(nextDirection);
          }}
        />
        {direction === null ? (
          <CalculatorEmptyState
            title="Selecione a direção da conversão"
            description="Os campos de entrada serão ajustados à direção escolhida."
          />
        ) : (
          <SimpleCalculatorApp
            key={direction}
            formState={{ values: formValues, setValues: setFormValues }}
            meta={meta}
            fields={getConversionFields(direction)}
            parseInput={parseForm}
            evaluateAsync={evaluateDropsConversion}
            inputTitle="Equipo gravitacional ou bomba"
            inputSubtitle="Informe o valor de entrada e o fator inteiro impresso no equipo."
          />
        )}
      </CalculatorStack>
    </CalculatorCanvas>
  );
}
