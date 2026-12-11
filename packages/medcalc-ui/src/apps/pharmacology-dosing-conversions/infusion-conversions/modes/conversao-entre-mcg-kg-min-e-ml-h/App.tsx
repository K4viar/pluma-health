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

import { evaluateInfusionConversion } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-entre-mcg-kg-min-e-ml-h/calculate";
import {
  parseInput,
  conversionDirectionItems,
  getConversionFields,
} from "@pluma/medcalc-presentation/forms/conversao-entre-mcg-kg-min-e-ml-h";
import type { InfusionConversionInput } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-entre-mcg-kg-min-e-ml-h/schema";

export default function App({ meta }: CalculatorAppProps) {
  const [direction, setDirection] = useState<InfusionConversionInput["mode"] | null>(null);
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
            setFormValues((values) => ({ ...values, doseMcgKgMin: "", rateMlH: "" }));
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
            evaluateAsync={evaluateInfusionConversion}
            inputTitle="Infusão contínua"
            inputSubtitle="Informe concentração final, peso e o valor ativo da conversão."
          />
        )}
      </CalculatorStack>
    </CalculatorCanvas>
  );
}
