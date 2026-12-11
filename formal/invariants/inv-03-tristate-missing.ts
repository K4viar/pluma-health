import { CalculatorId, ScoreProposalCard, TriStateField } from "@pluma/contracts";
import { Schema } from "effect";
import { isDeepStrictEqual } from "node:util";
import { type Awaitable, createdAt, InvariantCheck, proposalContext } from "./check";

type BooleanInputs = Readonly<Record<string, boolean>>;
type ScoreFields = Readonly<Record<string, TriStateField>>;
type ComputeScore = (inputs: BooleanInputs) => number;

export type ScoreEvaluate = (input: {
  fields: ScoreFields;
  evaluateLean: ComputeScore;
}) => Awaitable<ScoreProposalCard>;

export type LiveScoreEvaluate = (input: {
  fields: ScoreFields;
  observeLean: (inputs: unknown) => void;
}) => Awaitable<ScoreProposalCard>;

const variants: readonly TriStateField[] = [
  { state: "Confirmed", value: true, evidence: { sourceKind: "manual_note", sourceId: "note" } },
  { state: "ExplicitlyDenied", evidence: { sourceKind: "manual_note", sourceId: "note" } },
  {
    state: "Missing",
    evidence: { sourceKind: "manual_note", sourceId: null, checkedSources: ["note"] },
  },
];
const isField = Schema.is(TriStateField);
const isCard = Schema.is(ScoreProposalCard);

export const evaluateScoreModel: ScoreEvaluate = ({ fields, evaluateLean }) => {
  const card = {
    ...proposalContext,
    calculatorId: CalculatorId.make("invariant-boolean-instrument"),
    calculatorName: "Instrumento sintético",
    calculatorVersion: "1",
    fields,
  };
  const inputs: Record<string, boolean> = {};
  const missing: string[] = [];
  for (const [field, value] of Object.entries(fields)) {
    switch (value.state) {
      case "Missing":
        missing.push(field);
        break;
      case "ExplicitlyDenied":
        inputs[field] = false;
        break;
      case "Confirmed":
        if (typeof value.value !== "boolean") throw new Error("Expected a confirmed boolean");
        inputs[field] = value.value;
        break;
    }
  }
  const [firstMissing, ...otherMissing] = missing;
  if (firstMissing !== undefined) {
    return { ...card, kind: "partial", missingFields: [firstMissing, ...otherMissing] };
  }

  const score = evaluateLean(inputs);
  return {
    ...card,
    kind: "computable",
    scoreDisplay: String(score),
    numericScore: score,
    category: "Sintética",
    severity: "Sintética",
    interpretation: "Instrumento sintético",
    engineStamp: { engine: "medcalc-lean", engineVersion: "fixture", computedAt: createdAt },
  };
};

function* matrices(keys: readonly string[], fields: ScoreFields = {}): Generator<ScoreFields> {
  const [key, ...rest] = keys;
  if (key === undefined) {
    yield fields;
    return;
  }
  for (const variant of variants) yield* matrices(rest, { ...fields, [key]: variant });
}

export async function verifyTriStateMissing(
  scoreEvaluate?: ScoreEvaluate,
  liveScoreEvaluate?: LiveScoreEvaluate,
) {
  const check = new InvariantCheck("INV-03");
  for (const field of variants) {
    const { evidence, ...withoutEvidence } = field;
    for (const candidate of [field, withoutEvidence, { ...field, evidence: {} }]) {
      check.count("evidence schema cases");
      check.require(
        isField(candidate) === (candidate === field),
        { candidate, evidence },
        "Invalid evidence acceptance",
      );
    }
  }

  for (const keys of [
    ["a", "b", "c", "d"],
    ["a", "b", "c", "d", "e"],
  ]) {
    for (const fields of matrices(keys)) {
      const missing = keys.filter((key) => fields[key]?.state === "Missing");
      const verify = async (evaluate: ScoreEvaluate) => {
        const calls: BooleanInputs[] = [];
        const card = await evaluate({
          fields: structuredClone(fields),
          evaluateLean(inputs) {
            calls.push({ ...inputs });
            return 17;
          },
        });
        const example = { fields, card, calls };
        check.require(isCard(card), example, "Invalid ScoreProposalCard");
        for (const key of keys) {
          check.require(
            isDeepStrictEqual(card.fields[key], fields[key]),
            example,
            `Extracted value or evidence changed for ${key}`,
          );
        }
        if (missing.length > 0) {
          check.require(calls.length === 0, example, "Missing reached the Lean evaluator");
          check.require(
            card.kind === "partial" &&
              card.missingFields.length === missing.length &&
              missing.every((key) => card.missingFields.includes(key)) &&
              !("numericScore" in card) &&
              !("scoreDisplay" in card),
            example,
            "Missing must produce a partial card with exactly the missing fields and no score",
          );
          return;
        }

        const [inputs] = calls;
        check.require(
          calls.length === 1 &&
            inputs !== undefined &&
            Object.keys(inputs).length === keys.length &&
            keys.every((key) => inputs[key] === (fields[key]?.state === "Confirmed")),
          example,
          "Lean must receive the evidenced booleans",
        );
        check.require(
          card.kind === "computable" && card.numericScore === 17,
          example,
          "Complete inputs must produce the Lean result",
        );
      };
      await check.run(`3^${keys.length} matrices`, fields, () => verify(evaluateScoreModel));
      if (scoreEvaluate)
        await check.run(`live 3^${keys.length} matrices`, fields, () => verify(scoreEvaluate));
    }
  }
  if (liveScoreEvaluate) {
    const keys = ["cutDown", "annoyed", "guilty", "eyeOpener"];
    for (const fields of matrices(keys)) {
      await check.run("live CAGE matrices", fields, async () => {
        const calls: unknown[] = [];
        const card = await liveScoreEvaluate({ fields, observeLean: (input) => calls.push(input) });
        const example = { fields, card, calls };
        check.require(isCard(card), example, "Invalid live ScoreProposalCard");
        const missing = keys.filter((key) => fields[key]?.state === "Missing");
        for (const key of keys) {
          const field = card.fields[key];
          check.require(
            field?.state === fields[key]?.state &&
              field?.evidence.sourceKind === "manual_note" &&
              (field.state === "Missing"
                ? field.evidence.sourceId === null &&
                  field.evidence.checkedSources.includes("manual_note:note")
                : field.evidence.sourceId === "note" && !!field.evidence.excerpt),
            example,
            `Live extraction changed the state or lost its evidence for ${key}`,
          );
        }
        if (missing.length) {
          check.require(calls.length === 0, example, "Missing reached the live Lean evaluator");
          check.require(
            card.kind === "partial" &&
              isDeepStrictEqual([...card.missingFields].toSorted(), missing.toSorted()) &&
              !("numericScore" in card) &&
              !("scoreDisplay" in card),
            example,
            "Missing must produce a partial card with exactly the missing fields and no score",
          );
          return;
        }
        const confirmed = keys.filter((key) => fields[key]?.state === "Confirmed");
        check.require(
          isDeepStrictEqual(calls, [
            Object.fromEntries(keys.map((key) => [key, confirmed.includes(key)])),
          ]),
          example,
          "Live Lean must receive the evidenced booleans",
        );
        check.require(
          card.kind === "computable" &&
            card.engineStamp.engine === "medcalc-lean" &&
            card.numericScore === confirmed.length,
          example,
          "Complete CAGE inputs must produce the expected native Lean score",
        );
      });
    }
  }
  return check;
}
