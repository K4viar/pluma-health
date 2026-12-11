import { useMemo } from "react";
import { applyLeanFormOptions, type SimpleCalculatorField } from "@pluma/medcalc-presentation";

import {
  getLeanCalculatorSpec,
  type ClinicalEvaluateOptions,
} from "@pluma/medcalc-core/shared/clinical/index";

import { useLeanDescriptor } from "./useLeanDescriptor";

async function loadCalculatorInputSchema(
  calculatorId: string,
  options?: ClinicalEvaluateOptions,
): Promise<unknown> {
  const descriptor = await getLeanCalculatorSpec(calculatorId, options);
  if (!descriptor?.inputSchema) {
    throw new Error("Descritor de opções indisponível no núcleo clínico.");
  }
  return descriptor.inputSchema;
}

export function useLeanFormOptions(
  calculatorId: string,
  fields: SimpleCalculatorField[],
): SimpleCalculatorField[] {
  const descriptor = useLeanDescriptor(loadCalculatorInputSchema, calculatorId);
  const schema = descriptor.data;

  return useMemo(() => {
    return applyLeanFormOptions(fields, schema);
  }, [fields, schema]);
}
