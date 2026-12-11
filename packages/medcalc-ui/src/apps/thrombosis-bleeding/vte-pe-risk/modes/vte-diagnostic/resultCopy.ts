import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import type { VteDiagnosticFormInput } from "./form";
import { buildVteReview } from "./review";
import type { VteDiagnosticResult } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/vte-diagnostic/schema";

export function formatVteResultCopy({
  name,
  version,
  references,
  input,
  result,
  primaryValue,
}: {
  name: string;
  version: string;
  references: readonly string[];
  input: VteDiagnosticFormInput;
  result: VteDiagnosticResult;
  primaryValue: string;
}) {
  const results = [{ label: "Resultado", value: primaryValue }];
  if ("threshold" in result && result.isApplicable) {
    results.push({
      label: "Corte aplicado",
      value: `${result.threshold} ${result.dDimerUnit === "feu-ng-ml" ? "ng/mL FEU" : "ng/mL DDU"}`,
    });
  }
  return formatClinicalResultCopy({
    name,
    version,
    references,
    results,
    inputs: buildVteReview(input, name),
    interpretation: result.interpretation,
  });
}
