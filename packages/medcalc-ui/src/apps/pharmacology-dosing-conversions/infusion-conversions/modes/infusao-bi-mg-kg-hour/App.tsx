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

import { evaluatePediatricMgKgHourInfusion } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/infusao-bi-mg-kg-hour/calculate";
import {
  parseInput,
  getPediatricInfusionFields,
  pediatricInfusionDirectionItems,
} from "@pluma/medcalc-presentation/forms/infusao-bi-mg-kg-hour";
import type { PediatricMgKgHourInfusionInput } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/infusao-bi-mg-kg-hour/schema";

export default function App({ meta }: CalculatorAppProps) {
  const [direction, setDirection] = useState<PediatricMgKgHourInfusionInput["mode"] | null>(null);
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
          items={pediatricInfusionDirectionItems}
          value={direction}
          onChange={(nextDirection) => {
            if (nextDirection === direction) return;
            setFormValues((values) => ({ ...values, doseMgKgHour: "", rateMlHour: "" }));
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
            fields={getPediatricInfusionFields(direction)}
            parseInput={parseForm}
            evaluateAsync={evaluatePediatricMgKgHourInfusion}
            inputTitle="Infusão pediátrica"
            inputSubtitle="Use concentração final preparada e peso de dosagem conferido."
            invalidReason="Informe direção, peso, concentração preparada e o valor ativo da conversão."
          />
        )}
      </CalculatorStack>
    </CalculatorCanvas>
  );
}
