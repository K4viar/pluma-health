/**
 * Conservative out-of-reference check for lab results (UI guides audit
 * F-35). The reference range arrives as free OCR text, so a highlight is
 * only produced when the range parses unambiguously AND any unit named
 * in the range matches the result unit. Anything else returns null:
 * no highlight is better than a false clinical state. The UI labels the
 * mark "fora da referência informada" — the source is the report text,
 * not a validated reference interval.
 */

const NUMBER = String.raw`(\d+(?:[.,]\d+)?)`;
const RANGE = new RegExp(String.raw`^${NUMBER}\s*(?:-|–|a)\s*${NUMBER}\s*(.*)$`, "iu");
const UPPER = new RegExp(String.raw`^(?:<|≤|até)\s*${NUMBER}\s*(.*)$`, "iu");
const LOWER = new RegExp(String.raw`^(?:>|≥|acima de)\s*${NUMBER}\s*(.*)$`, "iu");

function parseNumber(text: string): number {
  return Number(text.replace(",", "."));
}

function unitMatches(rangeUnit: string, resultUnit: string | null | undefined): boolean {
  const unit = rangeUnit.trim().replace(/\.$/u, "");
  if (!unit) return true;
  if (!resultUnit) return false;
  return unit.toLocaleLowerCase("pt-BR") === resultUnit.trim().toLocaleLowerCase("pt-BR");
}

/** true = outside, false = inside, null = not safely comparable. */
export function outsideReference(
  value: unknown,
  unit: string | null | undefined,
  referenceRange: string | null | undefined,
): boolean | null {
  if (typeof value !== "number" || !Number.isFinite(value) || !referenceRange) return null;
  const text = referenceRange.trim();
  const range = RANGE.exec(text);
  if (range) {
    if (!unitMatches(range[3]!, unit)) return null;
    const low = parseNumber(range[1]!);
    const high = parseNumber(range[2]!);
    if (!(low <= high)) return null;
    return value < low || value > high;
  }
  const upper = UPPER.exec(text);
  if (upper) {
    if (!unitMatches(upper[2]!, unit)) return null;
    return value > parseNumber(upper[1]!);
  }
  const lower = LOWER.exec(text);
  if (lower) {
    if (!unitMatches(lower[2]!, unit)) return null;
    return value < parseNumber(lower[1]!);
  }
  return null;
}
