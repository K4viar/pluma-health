/**
 * Formula-injection-safe CSV cell encoder (RFC 4180 + spreadsheet protection).
 * Prefixes cells starting with control/formula characters (=, +, -, @, |, tab, CR, LF)
 * with a single quote before quoting.
 */
export function csvCell(value: string): string {
  const text = /^[\t\r\n]|^\s*[=+@|-]/u.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

export function formatCsvRow(cells: readonly string[]): string {
  return cells.map(csvCell).join(",");
}

export function formatCsvDocument(
  header: readonly string[],
  rows: readonly (readonly string[])[],
  includeBom = true,
): string {
  const body = [formatCsvRow(header), ...rows.map(formatCsvRow)].join("\r\n");
  return includeBom ? `\uFEFF${body}` : body;
}
