import type { ComputableScoreCard, ScoreProposalCard, TriStateField } from "@pluma/contracts";
import { calculate, getCalculator } from "@pluma/medcalc-core";

export type FieldValue = Extract<TriStateField, { state: "Confirmed" }>["value"];
export type ScoreInputs = Record<string, FieldValue>;

export function updateScoreInput(input: ScoreInputs, id: string, value: FieldValue | undefined) {
  if (value !== undefined) return { ...input, [id]: value };
  const updated = { ...input };
  delete updated[id];
  return updated;
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

export async function recalculateScore(
  card: ScoreProposalCard,
  input: ScoreInputs,
  fields: ScoreProposalCard["fields"],
): Promise<ComputableScoreCard> {
  const result = await calculate(card.calculatorId, input);
  if (result._tag === "Failure") throw new Error(result.failure.reason);
  const { calculatorId, value, engineStamp } = result.success;
  if (calculatorId !== card.calculatorId) {
    throw new Error("A resposta do motor clínico não corresponde à calculadora selecionada.");
  }
  if (!engineStamp.calculatorVersion || engineStamp.calculatorVersion !== card.calculatorVersion) {
    throw new Error("A versão da calculadora mudou. Gere uma nova proposta.");
  }
  const output = record(value);
  const interpretation = record(output.interpretation);
  if (
    typeof interpretation.summary !== "string" ||
    !interpretation.summary ||
    typeof interpretation.severity !== "string" ||
    !interpretation.severity
  ) {
    throw new Error("O resultado não tem uma interpretação disponível para a evolução.");
  }

  const display = [output.score, output.totalScore, output.value].find(
    (entry): entry is string | number =>
      (typeof entry === "number" && Number.isFinite(entry)) ||
      (typeof entry === "string" && entry.trim().length > 0),
  );
  const category = [
    output.category,
    output.classification,
    output.riskBand,
    output.riskLevel,
    output.riskClass,
  ].find((entry) => typeof entry === "string" && entry.trim());
  const calculatorVersion = engineStamp.calculatorVersion ?? card.calculatorVersion;
  return {
    kind: "computable",
    proposalId: card.proposalId,
    encounterId: card.encounterId,
    patientId: card.patientId,
    calculatorId: card.calculatorId,
    calculatorName: card.calculatorName,
    calculatorVersion,
    fields,
    scoreDisplay:
      display === undefined
        ? interpretation.summary
        : [String(display), typeof output.unit === "string" ? output.unit : ""]
            .filter(Boolean)
            .join(" "),
    ...(typeof display === "number" ? { numericScore: display } : {}),
    category: typeof category === "string" ? category : interpretation.summary,
    severity: interpretation.severity,
    interpretation: interpretation.summary,
    engineStamp: { ...engineStamp, computedAt: new Date().toISOString() },
  };
}

export function referencesFor(card: ScoreProposalCard) {
  return getCalculator(card.calculatorId)?.references ?? [];
}
