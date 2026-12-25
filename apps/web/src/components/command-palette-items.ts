export type CalculatorPaletteItem = {
  id: string;
  label: string;
  detail: string;
  calculatorId: string;
  toolId: string | undefined;
};

/**
 * Global search also finds calculators: the header search button and Ctrl+K
 * on the MedCalc hub open the command palette, so "sofa"/"curb" must not
 * come back empty just because calculators live in their own catalog.
 */
export function calculatorPaletteItems(
  results: readonly {
    entry: {
      key: string;
      name: string;
      calculator: { id: string; name: string };
      tool?: { id: string } | undefined;
    };
    approximate: boolean;
  }[],
): CalculatorPaletteItem[] {
  return results.map(({ entry, approximate }) => ({
    id: `calculator-${entry.key}`,
    label: approximate ? `${entry.name} — sugestão` : entry.name,
    detail: entry.tool ? entry.calculator.name : "MedCalc",
    calculatorId: entry.calculator.id,
    toolId: entry.tool?.id,
  }));
}
