import { useCallback, useMemo, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorStack,
  SimpleCalculatorApp,
} from "../../../../../shared/components/calculator/index";

import { evaluateKdigoAki } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-aki/calculate";
import {
  buildFields,
  getUrineFields,
  parseInput,
} from "@pluma/medcalc-presentation/forms/kdigo-aki";

export default function App({ meta }: CalculatorAppProps) {
  const [form, setForm] = useState<SimpleFormState>({});
  const [windowCount, setWindowCount] = useState(1);
  const windowFields = useMemo(
    () => Array.from({ length: windowCount }, (_, i) => getUrineFields(i)),
    [windowCount],
  );
  const fields = useMemo(() => buildFields(windowFields), [windowFields]);
  const parse = useCallback(
    (values: SimpleFormState) => parseInput(values, windowFields),
    [windowFields],
  );

  return (
    <CalculatorCanvas>
      <SimpleCalculatorApp
        meta={meta}
        fields={fields}
        formState={{ values: form, setValues: setForm }}
        parseInput={parse}
        evaluateAsync={evaluateKdigoAki}
        inputSubtitle="A diurese usa as janelas preenchidas desde a primeira. Registre-as em ordem, sem lacunas ou sobreposição."
        inputActions={
          <CalculatorStack space="compact">
            <CalculatorActionButton onClick={() => setWindowCount((count) => count + 1)}>
              Adicionar janela de diurese
            </CalculatorActionButton>
            {windowCount > 1 ? (
              <CalculatorActionButton
                variant="ghost"
                onClick={() => {
                  const last = windowFields.at(-1) ?? [];
                  setForm((current) => ({
                    ...current,
                    ...Object.fromEntries(last.map((field) => [field.name, undefined])),
                  }));
                  setWindowCount((count) => count - 1);
                }}
              >
                Remover última janela
              </CalculatorActionButton>
            ) : null}
          </CalculatorStack>
        }
      />
    </CalculatorCanvas>
  );
}
