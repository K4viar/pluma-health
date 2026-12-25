/**
 * Human-readable rendering of structured clinical values (UI guides
 * audit F-28): proposals and revision before/after must never show raw
 * JSON to the physician. Objects become "chave: valor" pairs, arrays a
 * comma list, booleans Sim/Não, null/undefined an explicit absence.
 * Technical JSON remains available only behind an explicit
 * "detalhes técnicos" disclosure where audit needs it.
 */
export function humanizeValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Não informado";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") return value.toLocaleString("pt-BR");
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.length ? value.map(humanizeValue).join(", ") : "Nenhum item";
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, entry]) => entry !== null && entry !== undefined && entry !== "",
    );
    return entries.length
      ? entries.map(([key, entry]) => `${key}: ${humanizeValue(entry)}`).join(" · ")
      : "Não informado";
  }
  return String(value);
}

export type FieldChange = { key: string; before: string; after: string };

/** Changed top-level fields between two snapshots, humanized. */
export function snapshotChanges(before: unknown, after: unknown): FieldChange[] {
  const beforeRecord =
    before && typeof before === "object" && !Array.isArray(before)
      ? (before as Record<string, unknown>)
      : {};
  const afterRecord =
    after && typeof after === "object" && !Array.isArray(after)
      ? (after as Record<string, unknown>)
      : {};
  const keys = [...new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)])];
  return keys
    .filter(
      (key) =>
        JSON.stringify(beforeRecord[key] ?? null) !== JSON.stringify(afterRecord[key] ?? null),
    )
    .map((key) => ({
      key,
      before: humanizeValue(beforeRecord[key]),
      after: humanizeValue(afterRecord[key]),
    }));
}
