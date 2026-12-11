import { NIHSS_SECTIONS } from "@pluma/medcalc-presentation/instruments/nihss";
import type { NihssFormAssessment } from "./form";
import { NIHSS_SCORE_ITEM_IDS } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/schema";
import type { CalculatorReviewItem } from "../../../shared/components/calculator/formStatus";

export function getNihssReviewItems(assessment: NihssFormAssessment) {
  const missing: CalculatorReviewItem[] = [];
  for (const section of NIHSS_SECTIONS) {
    for (const item of section.items) {
      if (assessment[item.id] === null)
        missing.push({ controlId: `nihss-${item.id}`, label: item.label, kind: "missing" });
    }
  }
  if (
    NIHSS_SCORE_ITEM_IDS.some((item) => assessment[item] === "UNTESTABLE") &&
    !assessment.untestableJustification.trim()
  ) {
    missing.push({
      controlId: "nihss-untestable-justification",
      label: "Justificativa clínica",
      kind: "missing",
    });
  }
  return missing;
}
