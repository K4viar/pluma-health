export const AMBIGUOUS_THOUSANDS_MESSAGE =
  "Use vírgula para decimais e retire o separador de milhar.";

export function parseFiniteNumber(raw: string): number | null {
  const normalized = raw.trim().replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) return null;

  const value = Number(normalized);
  // A nonzero mantissa that underflows is not a measured zero.
  if (value === 0 && /^[+-]?[0.]*[1-9]/u.test(normalized)) return null;
  return Number.isFinite(value) ? value : null;
}

export function parsePositiveNumber(raw: string): number | null {
  const value = parseFiniteNumber(raw);
  return value !== null && value > 0 ? value : null;
}

export function isAmbiguousThousandsGrouping(raw: string): boolean {
  return /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+$/.test(raw.trim());
}

export function parseUnambiguousFiniteNumber(raw: string): {
  readonly value: number | null;
  readonly ambiguous: boolean;
} {
  if (isAmbiguousThousandsGrouping(raw)) return { value: null, ambiguous: true };
  return { value: parseFiniteNumber(raw), ambiguous: false };
}
