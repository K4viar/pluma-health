import { SYSTEM_FIELDS, QSOFA_FIELDS } from "./content";
import type { SofaResult } from "@pluma/medcalc-core/apps/critical-care-sepsis/sofa/schema";

export function getSofaResultRows(result: SofaResult) {
  if (result.mode === "qsofa")
    return [
      { label: "qSOFA", value: String(result.score), unit: "pontos" },
      ...QSOFA_FIELDS.map((field) => ({
        label: field.resultLabel,
        value: String(Number(result.criteria[field.key])),
        unit: "pontos",
      })),
    ];
  return [
    ...(result.isComplete && result.totalScore != null
      ? [{ label: "SOFA-1 total", value: String(result.totalScore), unit: "pontos" }]
      : []),
    ...SYSTEM_FIELDS.map((system) => {
      const score = result.systems[system.key].score;
      return {
        label: system.title,
        value: score == null ? "Não avaliado" : String(score),
        unit: score == null ? "" : "pontos",
      };
    }),
  ];
}
