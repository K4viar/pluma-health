import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import { AGE_GROUP_OPTIONS, SEX_OPTIONS, RISK_FACTOR_ITEMS } from "./content";
import type { ChadsVascDraft } from "./draft";
import type { ChadsVascResult } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/schema";

export function chadsReview(draft: ChadsVascDraft) {
  return [
    ...(draft.ageGroup === null
      ? [{ controlId: "chads-age", label: "Faixa etária", kind: "missing" as const }]
      : []),
    ...(draft.sex === null
      ? [{ controlId: "chads-sex", label: "Sexo", kind: "missing" as const }]
      : []),
    ...RISK_FACTOR_ITEMS.filter((item) => draft[item.key] === null).map((item) => ({
      controlId: `chads-${item.key}`,
      label: item.label,
      kind: "missing" as const,
    })),
  ];
}
export function chadsInputs(draft: ChadsVascDraft) {
  return [
    {
      label: "Idade",
      value: AGE_GROUP_OPTIONS.find((option) => option.value === draft.ageGroup)?.label ?? "",
    },
    { label: "Sexo", value: SEX_OPTIONS.find((option) => option.value === draft.sex)?.label ?? "" },
    ...RISK_FACTOR_ITEMS.map((item) => ({
      label: item.label,
      value: draft[item.key] ? "Sim" : "Não",
    })),
  ];
}
export function chadsCopy(
  meta: { name: string; version: string; references: readonly string[] },
  draft: ChadsVascDraft,
  result: ChadsVascResult,
) {
  return formatClinicalResultCopy({
    ...meta,
    results: [
      { label: "CHA₂DS₂-VA", value: String(result.cha2ds2VaScore) },
      { label: "VASc histórico", value: String(result.score) },
      { label: "AVC isquêmico (coorte histórica)", value: String(result.strokeRisk), unit: "%" },
      {
        label: "AVC/TIA/Embolia (coorte histórica)",
        value: String(result.thromboembolismRisk),
        unit: "%",
      },
    ],
    inputs: chadsInputs(draft),
    interpretation: result.interpretation,
  });
}
