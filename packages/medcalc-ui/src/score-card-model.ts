import type { ComputableScoreCard, ScoreProposalCard, TriStateField } from "@pluma/contracts";
import { buildCanonicalScoreEvaluation, calculate, getCalculator } from "@pluma/medcalc-core";
import { getLeanCalculatorSpec } from "@pluma/medcalc-core/lean/index";

export type FieldValue = Extract<TriStateField, { state: "Confirmed" }>["value"];
export type ScoreInputs = Record<string, FieldValue>;

export function updateScoreInput(input: ScoreInputs, id: string, value: FieldValue | undefined) {
  if (value !== undefined) return { ...input, [id]: value };
  const updated = { ...input };
  delete updated[id];
  return updated;
}

export async function recalculateScore(
  card: ScoreProposalCard,
  input: ScoreInputs,
  fields: ScoreProposalCard["fields"],
): Promise<ComputableScoreCard> {
  const [result, spec] = await Promise.all([
    calculate(card.calculatorId, input),
    getLeanCalculatorSpec(card.calculatorId),
  ]);
  if (result._tag === "Failure") throw new Error(result.failure.reason);
  if (!spec || spec.id !== card.calculatorId) {
    throw new Error("Descritor da calculadora indisponível.");
  }
  const { calculatorId, engineStamp } = result.success;
  if (calculatorId !== card.calculatorId) {
    throw new Error("A resposta do motor clínico não corresponde à calculadora selecionada.");
  }
  if (!engineStamp.calculatorVersion || engineStamp.calculatorVersion !== card.calculatorVersion) {
    throw new Error("A versão da calculadora mudou. Gere uma nova proposta.");
  }
  const canonical = buildCanonicalScoreEvaluation({
    calculatorId: card.calculatorId,
    spec,
    fields,
    values: input,
    evaluated: result.success,
  });
  return {
    kind: "computable",
    proposalId: card.proposalId,
    encounterId: card.encounterId,
    patientId: card.patientId,
    calculatorId: card.calculatorId,
    calculatorName: canonical.calculatorName,
    calculatorVersion: canonical.calculatorVersion,
    fields,
    scoreDisplay: canonical.scoreDisplay,
    ...(canonical.numericScore !== undefined ? { numericScore: canonical.numericScore } : {}),
    category: canonical.category,
    severity: canonical.severity,
    interpretation: canonical.interpretation,
    engineStamp: canonical.engineStamp,
    engineResult: canonical.engineResult,
    trace: canonical.trace,
  };
}

export function referencesFor(card: ScoreProposalCard) {
  return getCalculator(card.calculatorId)?.references ?? [];
}
