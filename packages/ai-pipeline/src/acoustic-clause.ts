import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";

export interface AcousticTurn {
  readonly text: string;
  readonly turnId?: string;
  readonly sourceId?: string;
  readonly uncertainties?: readonly AcousticUncertainty[];
}

export function location(
  turn: AcousticTurn,
  span: AcousticUncertainty,
): [number, number] | undefined {
  if (span.startChar !== undefined && span.endChar !== undefined)
    return [span.startChar, span.endChar];
  if (!span.surfaceText) return undefined;
  const first = turn.text.indexOf(span.surfaceText);
  if (first < 0 || first !== turn.text.lastIndexOf(span.surfaceText)) return undefined;
  const start = Array.from(turn.text.slice(0, first)).length;
  return [start, start + Array.from(span.surfaceText).length];
}

const boundary = /[;!?\n]|(?<!\d)\.|\.(?!\d)/u;

export function clauseBounds(
  turn: AcousticTurn,
  span: AcousticUncertainty,
): [number, number] | undefined {
  const at = location(turn, span);
  if (!at) return undefined;
  const chars = Array.from(turn.text);
  const left = chars.slice(0, at[0]).join("").split(boundary).at(-1)?.trimStart() ?? "";
  const right = chars.slice(at[1]).join("").split(boundary)[0]?.trimEnd() ?? "";
  return [at[0] - Array.from(left).length, at[1] + Array.from(right).length];
}

export function acousticClause(
  turn: AcousticTurn,
  span: AcousticUncertainty,
  reading = span.surfaceText,
) {
  const at = location(turn, span);
  const bounds = clauseBounds(turn, span);
  if (!at || !bounds) return "";
  const chars = Array.from(turn.text);
  const before = chars.slice(bounds[0], at[0]).join("");
  const after = chars.slice(at[1], bounds[1]).join("");
  const leftSpace = !span.surfaceText && reading && /[\p{L}\p{N}]$/u.test(before) ? " " : "";
  const rightSpace = !span.surfaceText && reading && /^[\p{L}\p{N}]/u.test(after) ? " " : "";
  return before + leftSpace + reading + rightSpace + after;
}

export const normalize = (text: string) =>
  (
    text
      .toLowerCase()
      .normalize("NFD")
      .replaceAll(/\p{M}/gu, "")
      .match(/\d+(?:[.,]\d+)?|\p{L}+|%/gu) ?? []
  ).join(" ");
export const contains = (text: string, term: string) =>
  term.length > 0 && (" " + text + " ").includes(" " + term + " ");
export function claim(text: string) {
  return normalize(text)
    .replaceAll(/\b(?:nao (?:tem|apresenta)|nega ter|negou)\b/gu, "nega")
    .replaceAll(/\b(?:us[ao]|tom[ao]|utiliz[ao]|faz uso de|em uso de)\b/gu, "usa");
}

export function explicitMedicationDenial(
  turn: AcousticTurn,
  span: AcousticUncertainty,
  notes: readonly string[],
) {
  if (
    span.kind !== "substitution" ||
    !/^(?:(?:(?:o|a) )?paciente |eu )?usa candidato(?: \d+(?:[,.]\d+)? (?:mg|mcg|g|ml|ui))?$/u.test(
      claim(acousticClause(turn, span, "candidato")),
    )
  )
    return undefined;
  const bounds = clauseBounds(turn, span);
  if (
    !bounds ||
    turn.uncertainties?.some((other) => {
      if (other.id === span.id) return false;
      const at = location(turn, other);
      return !at || (at[0] <= bounds[1] && bounds[0] <= at[1]);
    })
  )
    return undefined;
  const names = new Set(
    [span.surfaceText, ...span.alternatives.map((alt) => alt.text)].map(normalize),
  );
  if (names.size < 2 || Array.from(names).some((name) => !/^\p{L}+(?: \p{L}+)*$/u.test(name)))
    return undefined;
  const relevant = Array.from(new Set(notes)).filter((note) =>
    Array.from(names).some((name) => contains(normalize(note), name)),
  );
  if (relevant.length !== 1) return undefined;
  const note = relevant[0]!;
  const denied = /^(?:(?:(?:o|a) )?paciente )?nao usa (.+)$/u
    .exec(claim(note))?.[1]
    ?.split(" nem ");
  return denied &&
    denied.length === names.size &&
    Array.from(names).every((name) => denied.includes(name))
    ? note
    : undefined;
}
