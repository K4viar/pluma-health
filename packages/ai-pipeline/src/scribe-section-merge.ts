import type { SourceConflict } from "@pluma/contracts/ai/scribe";
import type { EncounterId } from "@pluma/contracts/primitives/ids";
import type { EvidenceRef } from "@pluma/contracts/primitives/provenance";
import { concordantScribeClaims, protectScribeNotes } from "./scribe-note-conflicts";

export function normalizeSectionKey(label: string) {
  return label
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
}

export function createScribeSectionMerge(
  manualSections: Readonly<Record<string, string>>,
  encounterId: EncounterId,
) {
  const protectNotes = protectScribeNotes(manualSections);
  const manualByKey = new Map<string, { field: string; value: string }>();
  const sections = new Map<string, string>();
  for (const [field, value] of Object.entries(manualSections)) {
    if (!value.trim()) continue;
    sections.set(field, value);
    manualByKey.set(normalizeSectionKey(field), { field, value });
  }
  const structuredKeys = new Set<string>();
  const conflicts: SourceConflict[] = [];
  const evidence: EvidenceRef[] = [];

  function protect(
    text: string,
    refs: readonly EvidenceRef[],
    source: SourceConflict["competingSource"],
  ) {
    const corrected = protectNotes(text, refs, source);
    conflicts.push(...corrected.conflicts);
    for (const conflict of corrected.conflicts) {
      evidence.push({
        sourceKind: "manual_note",
        sourceId: encounterId,
        excerpt: manualSections[conflict.field]!,
      });
    }
    return corrected.text;
  }

  function occupied(
    field: string,
    value: string,
    competingSource: SourceConflict["competingSource"],
    refs: readonly EvidenceRef[],
  ) {
    evidence.push(...refs);
    const key = normalizeSectionKey(field);
    const manual = manualByKey.get(key);
    if (!manual) {
      if (!structuredKeys.has(key)) return false;
      protect(value, refs, competingSource);
      return true;
    }
    const source = refs.find((ref) => ref.sourceKind === competingSource);
    if (source && !concordantScribeClaims(manual.value, value)) {
      conflicts.push({
        field: manual.field,
        manualValue: manual.value,
        competingValue: value,
        competingSource,
        resolution: "kept_manual",
        evidence: source,
      });
    }
    return true;
  }

  return {
    sections,
    conflicts,
    evidence,
    occupied,
    protect,
    addStructured(field: string, value: string) {
      if (!value.trim()) return;
      const refs = [
        { sourceKind: "structured_chart", sourceId: encounterId, excerpt: value },
      ] as const;
      if (occupied(field, value, "structured_chart", refs)) return;
      const text = protect(value, refs, "structured_chart");
      if (text.trim()) {
        structuredKeys.add(normalizeSectionKey(field));
        sections.set(field, text);
      }
    },
  };
}
