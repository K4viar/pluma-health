import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import { GROUPED_ITEMS } from "./content";
import type { HasBledDraft } from "./draft";
import type { HasBledResult } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/schema";

export function hasBledReview(draft: HasBledDraft) {
  return GROUPED_ITEMS.flatMap((group) =>
    group.items
      .filter((item) => draft[item.key] === null)
      .map((item) => ({
        controlId: `has-bled-${item.key}`,
        label: item.label,
        kind: "missing" as const,
      })),
  );
}

export function hasBledInputs(draft: HasBledDraft) {
  return GROUPED_ITEMS.flatMap((group) =>
    group.items.map((item) => ({ label: item.label, value: draft[item.key] ? "Sim" : "Não" })),
  );
}

export function hasBledCopy(
  meta: { name: string; version: string; references: readonly string[] },
  draft: HasBledDraft,
  result: HasBledResult,
) {
  return formatClinicalResultCopy({
    ...meta,
    results: [
      { label: "HAS-BLED", value: String(result.score) },
      { label: "Risco anual estimado", value: result.annualBleedingRisk },
    ],
    inputs: hasBledInputs(draft),
    interpretation: result.interpretation,
  });
}
