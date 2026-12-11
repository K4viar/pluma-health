import { SourceConflict } from "@pluma/contracts";
import { Schema, SchemaAST } from "effect";
import { type Awaitable, InvariantCheck } from "./check";

type Candidate = { value: string; sourceId: string };
type ScribeMergeInput = {
  field: string;
  manual: string | undefined;
  structured: Candidate | undefined;
  transcript: Candidate | undefined;
};

export type ScribeMerge = (input: ScribeMergeInput) => Awaitable<{
  value: string | undefined;
  conflicts: readonly SourceConflict[];
}>;

const isConflict = Schema.is(SourceConflict);

export const mergeScribeModel: ScribeMerge = ({ field, manual, structured, transcript }) => {
  if (!manual) return { value: (structured ?? transcript)?.value, conflicts: [] };
  const conflicts: SourceConflict[] = [];
  if (structured && structured.value !== manual) {
    conflicts.push({
      field,
      manualValue: manual,
      competingSource: "structured_chart",
      competingValue: structured.value,
      resolution: "kept_manual",
      evidence: { sourceKind: "structured_chart", sourceId: structured.sourceId },
    });
  }
  if (transcript && transcript.value !== manual) {
    conflicts.push({
      field,
      manualValue: manual,
      competingSource: "audio_transcript",
      competingValue: transcript.value,
      resolution: "kept_manual",
      evidence: { sourceKind: "audio_transcript", sourceId: transcript.sourceId },
    });
  }
  return { value: manual, conflicts };
};

export async function verifyManualPrecedence(scribeMerge?: ScribeMerge) {
  const check = new InvariantCheck("INV-02");
  const v1 = "  valor 1\n";
  const v2 = "Valor 2";
  const alternatives = [undefined, v1, v2, "valor 3"];
  for (const manual of [undefined, "", v1, v2]) {
    for (const structuredValue of alternatives) {
      for (const transcriptValue of alternatives) {
        const input = {
          field: "assessment",
          manual,
          structured:
            structuredValue === undefined
              ? undefined
              : { value: structuredValue, sourceId: "invariant-encounter" },
          transcript:
            transcriptValue === undefined
              ? undefined
              : { value: transcriptValue, sourceId: "transcript-turn" },
        };
        const verify = async (merge: ScribeMerge) => {
          const output = await merge(structuredClone(input));
          const expectedValue = manual || structuredValue || transcriptValue;
          check.require(output.value === expectedValue, { input, output }, "Wrong winning value");

          const competitors = [
            { kind: "structured_chart", candidate: input.structured },
            { kind: "audio_transcript", candidate: input.transcript },
          ];
          let expectedCount = 0;
          for (const { kind, candidate } of competitors) {
            if (!manual || !candidate || candidate.value === manual) continue;
            expectedCount++;
            check.require(
              output.conflicts.some(
                (conflict) =>
                  isConflict(conflict) &&
                  conflict.field === input.field &&
                  conflict.manualValue === manual &&
                  conflict.competingSource === kind &&
                  conflict.competingValue === candidate.value &&
                  conflict.evidence.sourceKind === kind &&
                  conflict.evidence.sourceId === candidate.sourceId,
              ),
              { input, output },
              `Missing valid conflict for ${kind}`,
            );
          }
          check.require(
            output.conflicts.length === expectedCount,
            { input, output },
            "Wrong number of conflicts",
          );
        };
        await check.run("merge states", input, () => verify(mergeScribeModel));
        if (scribeMerge) await check.run("live merge states", input, () => verify(scribeMerge));
      }
    }
  }

  const resolutionSchema = SourceConflict.fields.resolution.ast;
  check.require(
    SchemaAST.isLiteral(resolutionSchema) && resolutionSchema.literal === "kept_manual",
    resolutionSchema,
    "SourceConflict resolution must be a kept_manual literal",
  );
  const conflict = {
    field: "assessment",
    manualValue: v1,
    competingSource: "structured_chart",
    competingValue: v2,
    evidence: { sourceKind: "structured_chart", sourceId: "invariant-encounter" },
  };
  for (const resolution of [
    "kept_manual",
    "kept_structured",
    "kept_transcript",
    "",
    false,
    0,
    null,
    undefined,
  ]) {
    check.count("resolution schema cases");
    check.require(
      isConflict({ ...conflict, resolution }) === (resolution === "kept_manual"),
      { resolution },
      "SourceConflict must accept exactly the kept_manual resolution",
    );
  }
  return check;
}
