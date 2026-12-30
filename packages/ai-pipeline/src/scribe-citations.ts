import type { EvidenceRef } from "@pluma/contracts/primitives/provenance";
import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import { Schema } from "effect";
import { normalize } from "./acoustic-clause";

export const scribeCitation = Schema.Union([
  Schema.Struct({ anchor: Schema.NonEmptyString }),
  Schema.Struct({
    turnIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    excerpt: Schema.NonEmptyString,
  }),
]);

export function citationPassages(
  turn: {
    readonly literal: string;
    readonly evidence: readonly EvidenceRef[];
    readonly uncertainties?: readonly AcousticUncertainty[];
  },
  turnIndex: number,
) {
  const modified = Boolean(turn.uncertainties?.length);
  const excerpts = modified ? [turn.literal] : turn.literal.split(/\n+|(?<=[.!?;])\s+/u);
  return excerpts.flatMap((text, index) => {
    const alternatives =
      turn.uncertainties?.flatMap((span) =>
        !span.status || span.status === "open" ? span.alternatives.map((alt) => alt.text) : [],
      ) ?? [];
    if (!text.trim() && !alternatives.some(Boolean)) return [];
    const evidence = modified
      ? turn.evidence
      : turn.evidence.map((ref) => ({ ...ref, excerpt: text.trim() }));
    return [
      {
        anchor: `T${turnIndex}P${index}`,
        text: text.trim(),
        evidence,
        readings: [text, ...alternatives],
      },
    ];
  });
}

const general = new Set(
  (
    "o a as os um uma de em do da dos das no na nos nas ao aos por para com como que " +
    "se eu me ele ela e ou esta este sobre pelo pela durante quanto qual relação paciente atendimento " +
    "consulta profissional médico medica refere relata relato relatado relatada informa informado " +
    "descreve apresenta apresentado história principal queixa avaliação dado segundo diz afirma usa uso " +
    "sente sentir tem ter foi ser também clinico clinica há ha aproximadamente"
  )
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .split(/\s+/u),
);

function inflection(word: string) {
  const base = word.replace(/(?:ancas?|acos?|adas?|ados?|[oa]s?|s)$/u, "");
  return base.length >= 4 ? base : word;
}

/** Lexical screen for historical acoustic previews only; never a semantic assertion. */
export function acousticPreviewProse(content: string, readings: readonly string[]) {
  const literals = readings.map(normalize);
  const source = new Set(literals.join(" ").split(" ").filter(Boolean));
  const stems = new Set(Array.from(source, inflection));
  const sentences = content.split(/\n+|(?<=[.!?;])\s+/u).filter((sentence) => sentence.trim());
  const supported = sentences.filter((sentence) => {
    const normalized = normalize(sentence);
    const tokens = normalized.split(" ");
    const doses =
      normalized.match(/\b\d+(?:[.,]\d+)? (?:mg|mcg|g|kg|ml|l|ui|mmhg|bpm|irpm)\b/gu) ?? [];
    return (
      doses.every((dose) =>
        literals.some((literal) => (" " + literal + " ").includes(" " + dose + " ")),
      ) &&
      tokens.every((token) => !/^\d/u.test(token) || source.has(token)) &&
      tokens.some(
        (token) =>
          !general.has(token) &&
          !/^\d/u.test(token) &&
          token.length > 1 &&
          stems.has(inflection(token)),
      )
    );
  });
  return supported.length === sentences.length ? content : supported.join(" ");
}
