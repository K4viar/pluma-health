import type { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import type {
  AcousticUncertainty,
  PendingReviewItem,
} from "@pluma/contracts/realtime/audio-stream";

const fieldKey = (label: string) =>
  label
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
const paragraphs = (text: string) =>
  text
    .split(/\r?\n+/u)
    .map((line) => line.trim())
    .filter(Boolean);
const paragraphKey = (line: string) => line.normalize("NFC").replace(/\s+/gu, " ");
function normalizeContainmentText(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
export function containsNormalizedText(haystack: string, needle: string) {
  const target = normalizeContainmentText(needle);
  if (!target) return false;
  return ` ${normalizeContainmentText(haystack)} `.includes(` ${target} `);
}

export function scribeSectionBlocks(
  proposal: Pick<ScribeDraftProposal, "sections" | "conflicts">,
  manualSections: Readonly<Record<string, string>>,
) {
  const occupied = new Set([
    ...proposal.conflicts.map(({ field }) => fieldKey(field)),
    ...Object.entries(manualSections).flatMap(([field, text]) =>
      text.trim() ? [fieldKey(field)] : [],
    ),
  ]);
  const existingTexts = Object.values(manualSections).filter((text) => text.trim());
  const seen = new Set(existingTexts.flatMap(paragraphs).map(paragraphKey));
  const blocks = [];
  for (const [field, text] of Object.entries(proposal.sections)) {
    if (occupied.has(fieldKey(field))) continue;
    const additions = paragraphs(text).filter((line) => {
      const key = paragraphKey(line);
      if (seen.has(key) || existingTexts.some((existing) => containsNormalizedText(existing, line)))
        return false;
      seen.add(key);
      return true;
    });
    if (additions.length) blocks.push({ title: field.trim(), paragraphs: additions });
  }
  return blocks;
}

export function openAudioReviewPoints(
  turns: readonly { readonly uncertainties?: readonly AcousticUncertainty[] }[],
  pendingReview: readonly PendingReviewItem[],
) {
  const ids = new Set(pendingReview.map((item) => item.uncertaintyId));
  const points = new Map<string, AcousticUncertainty>();
  for (const turn of turns) {
    for (const point of turn.uncertainties ?? []) {
      if ((point.promoted || ids.has(point.id)) && (!point.status || point.status === "open"))
        points.set(point.id, point);
    }
  }
  return [...points.values()];
}

export function scribeReviewRange(text: string, point: AcousticUncertainty, turnText?: string) {
  if (text === turnText && point.startChar !== undefined && point.endChar !== undefined) {
    const chars = Array.from(text);
    if (chars.slice(point.startChar, point.endChar).join("") === point.surfaceText)
      return {
        from: chars.slice(0, point.startChar).join("").length,
        to: chars.slice(0, point.endChar).join("").length,
      };
  }
  const words = [...new Set([point.surfaceText, ...point.alternatives.map((item) => item.text)])]
    .filter(Boolean)
    .toSorted((a, b) => b.length - a.length);
  if (!words.length) return undefined;
  const matches = [
    ...text.matchAll(
      new RegExp(
        "(?<![\\p{L}\\p{N}])(?:" + words.map(RegExp.escape).join("|") + ")(?![\\p{L}\\p{N}])",
        "giu",
      ),
    ),
  ];
  if (matches.length !== 1) return undefined;
  const match = matches[0]!;
  return { from: match.index, to: match.index + match[0].length };
}

export function amendScribeReview(
  draft: ScribeDraftProposal,
  point: AcousticUncertainty,
  turnText?: string,
) {
  if (!point.status || point.status === "open" || point.chosenText === undefined) return undefined;
  const items = draft.pendingReview?.filter(
    (item) => item.uncertaintyId === point.id && item.targetDomain === "anamnesis",
  );
  if (!items?.length) return draft;
  if (draft.grounding || draft.fieldReviews || point.status === "resolved_by_note")
    return undefined;
  const sections = { ...draft.sections };
  for (const section of new Set(items.map((item) => item.targetPath))) {
    const text = sections[section];
    if (!text) return undefined;
    const match = scribeReviewRange(text, point, turnText);
    if (!match) return undefined;
    let chosen = point.chosenText;
    if (chosen && match.from === match.to) {
      if (/[\p{L}\p{N}]$/u.test(text.slice(0, match.from))) chosen = " " + chosen;
      if (/^[\p{L}\p{N}]/u.test(text.slice(match.to))) chosen += " ";
    }
    const after = text.slice(match.to);
    const before = text.slice(0, match.from);
    sections[section] =
      before + chosen + (!chosen && /\s$/u.test(before) ? after.trimStart() : after);
  }
  return {
    ...draft,
    sections,
    pendingReview: draft.pendingReview!.filter((item) => item.uncertaintyId !== point.id),
  };
}
