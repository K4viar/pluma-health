import type { AcceptedEncounterScore } from "@pluma/contracts/realtime/encounter-api";

export function scoreSummary(
  score: Pick<
    AcceptedEncounterScore,
    "calculatorName" | "scoreDisplay" | "category" | "interpretation"
  >,
) {
  return `${score.calculatorName}: ${score.scoreDisplay} · ${score.category}. ${score.interpretation}`;
}
