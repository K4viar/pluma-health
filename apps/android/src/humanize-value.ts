/**
 * Human-readable rendering of structured clinical values (UI guides
 * audit F-28): proposals and revision before/after must never show raw
 * JSON to the physician. Objects become "chave: valor" pairs, arrays a
 * comma list, booleans Sim/Não, null/undefined an explicit absence.
 * Technical JSON remains available only behind an explicit
 * "detalhes técnicos" disclosure where audit needs it.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function humanizeValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Não informado";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number")
    return value.toLocaleString("pt-BR", { maximumSignificantDigits: 21 });
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.length ? value.map(humanizeValue).join(", ") : "Nenhum item";
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(
      ([, entry]) => entry !== null && entry !== undefined && entry !== "",
    );
    return entries.length
      ? entries.map(([key, entry]) => `${key}: ${humanizeValue(entry)}`).join(" · ")
      : "Não informado";
  }
  return "Não informado";
}

export type FieldChange = { key: string; before: string; after: string };

/** Changed top-level fields between two snapshots, humanized. */
export function snapshotChanges(before: unknown, after: unknown): FieldChange[] {
  const beforeRecord = isRecord(before) ? before : {};
  const afterRecord = isRecord(after) ? after : {};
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
