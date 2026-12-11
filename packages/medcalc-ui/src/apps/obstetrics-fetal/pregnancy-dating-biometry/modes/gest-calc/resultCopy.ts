import type { CalculatorInputReviewItem } from "@pluma/medcalc-presentation";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import type { GestCalcResult } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/schema";

export function formatGestCalcCopy(
  result: GestCalcResult,
  inputs: readonly CalculatorInputReviewItem[],
  referenceDate: string,
  version: string,
  references: readonly string[],
) {
  const candidates = Object.entries(result.candidates).flatMap(([method, candidate]) =>
    candidate
      ? [
          {
            label: `Estimativa ${method.toUpperCase()}`,
            value: `${candidate.gestationalAgeWeeks}s ${candidate.gestationalAgeDays}d; DPP ${candidate.edd}`,
          },
        ]
      : [],
  );
  return formatClinicalResultCopy({
    name: "Idade gestacional e datação",
    version,
    results: [
      { label: "Base selecionada", value: result.selectedMethod },
      {
        label: "Idade gestacional atual",
        value: `${result.gestationalAgeWeeks}s ${result.gestationalAgeDays}d`,
      },
      { label: "Data provável do parto", value: result.edd },
      { label: "Decisão clínica", value: result.decision.message },
      ...(result.discrepancy ? [{ label: "Discrepância", value: result.discrepancy.message }] : []),
      ...candidates,
    ],
    inputs: [{ label: "Data de referência", value: referenceDate }, ...inputs],
    interpretation: result.interpretation,
    references,
  });
}
