// Retrieval is only for a speculative draft; the independent verifier must
// still receive every source. IDs and whole source bodies are never rewritten.
const stopWords = new Set([
  "aos",
  "com",
  "como",
  "das",
  "dos",
  "deste",
  "desta",
  "esse",
  "essa",
  "este",
  "esta",
  "que",
  "para",
  "pela",
  "pelo",
  "por",
  "uma",
  "uns",
  "umas",
  "sem",
  "sobre",
  "qual",
  "quais",
  "informe",
  "registre",
  "descreva",
  "campo",
  "paciente",
  "clinico",
  "clinica",
  "documentado",
  "documentada",
  "registrado",
  "registrada",
  "dados",
  "informacao",
]);

function terms(text: string) {
  return new Set(
    (
      text
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .match(/[\p{L}\p{N}]{3,}/gu) ?? []
    ).filter((word) => !stopWords.has(word)),
  );
}

export interface DraftEvidence {
  readonly text: string;
  readonly title?: string;
  readonly mandatory?: boolean;
}

export function selectDraftEvidence(
  sources: readonly DraftEvidence[],
  queries: readonly string[],
): readonly number[] {
  const all = sources.map((_, index) => index);
  if (sources.length < 12 || !queries.length) return all;
  const indexed = sources.map((source) => terms(`${source.title ?? ""}\n${source.text}`));
  const selected = new Set(all.filter((index) => sources[index]!.mandatory));
  for (const query of queries) {
    const keys = terms(query);
    if (!keys.size) return all;
    const matches = all
      .map((index) => ({
        index,
        rank: [...keys].filter((word) => indexed[index]!.has(word)).length,
      }))
      .filter(({ rank }) => rank > 0)
      .toSorted((a, b) => b.rank - a.rank || a.index - b.index);
    // Unmatched concepts must not be treated as absence. If a field cannot
    // be retrieved lexically, give the draft its original full context.
    if (!matches.length) return all;
    const best = matches[0]!.rank;
    for (const { index, rank } of matches) {
      if (rank < Math.max(1, best - 1)) continue;
      selected.add(index);
      // Preserve nearby turns/records as context, including corrections and negations.
      if (index > 0) selected.add(index - 1);
      if (index + 1 < sources.length) selected.add(index + 1);
    }
  }
  const result = all.filter((index) => selected.has(index));
  const total = sources.reduce((size, source) => size + source.text.length, 0);
  const kept = result.reduce((size, index) => size + sources[index]!.text.length, 0);
  return kept < total * 0.8 ? result : all;
}
