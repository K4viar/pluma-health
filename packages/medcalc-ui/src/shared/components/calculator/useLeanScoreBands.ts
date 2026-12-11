import {
  getLeanCalculatorSpec,
  type ClinicalEvaluateOptions,
} from "@pluma/medcalc-core/shared/clinical/index";

import type { CalculatorScoreScaleBand } from "./CalculatorScoreScale.helpers";
import { useLeanDescriptor } from "./useLeanDescriptor";

const EMPTY_BANDS: readonly CalculatorScoreScaleBand[] = [];

async function loadScoreBands(
  calculatorId: string,
  options?: ClinicalEvaluateOptions,
): Promise<readonly CalculatorScoreScaleBand[]> {
  const descriptor = await getLeanCalculatorSpec(calculatorId, options);
  if (!descriptor?.scoreBands) {
    throw new Error("Faixas do escore indisponíveis no núcleo clínico.");
  }
  return descriptor.scoreBands;
}

async function loadOptionalScoreBands(
  calculatorId: string,
  options?: ClinicalEvaluateOptions,
): Promise<readonly CalculatorScoreScaleBand[]> {
  const descriptor = await getLeanCalculatorSpec(calculatorId, options);
  return descriptor?.scoreBands ?? EMPTY_BANDS;
}

export function useLeanScoreBands(calculatorId: string): readonly CalculatorScoreScaleBand[] {
  const descriptor = useLeanDescriptor(loadScoreBands, calculatorId);
  return descriptor.data ?? EMPTY_BANDS;
}

export function useOptionalLeanScoreBands(
  calculatorId: string,
): readonly CalculatorScoreScaleBand[] {
  const descriptor = useLeanDescriptor(loadOptionalScoreBands, calculatorId);
  return descriptor.data ?? EMPTY_BANDS;
}
