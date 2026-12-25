export {
  calculators,
  getCalculatorMetadata,
  getLazyCalculator,
  lazyCalculators,
  isCalculatorId,
} from "./registry/calculators";
export type {
  CalculatorAppProps,
  CalculatorCategory,
  CalculatorComponent,
  CalculatorMetadata,
  CalculatorTool,
} from "./registry/contracts";
export type { CalculatorId } from "./registry/calculators";
export {
  CATALOG,
  CATALOG_BY_KEY,
  canUseFuzzySearch,
  catalogKey,
  getFuzzySearchStatus,
  isFuzzySearchReady,
  loadFuzzySearch,
  prepareCatalogSearch,
  searchCatalog,
  subscribeFuzzySearchReady,
  type CatalogEntry,
  type CatalogFilters,
  type CatalogResult,
  type FuzzySearchStatus,
  type PrepareCatalogSearchOptions,
} from "./registry/catalog";
export {
  CALCULATOR_INTENT_LABELS,
  NAVIGATION_CATEGORY_LABELS,
  calculatorIntents,
  formatCalculatorIntent,
  formatNavigationCategory,
  type CalculatorIntent,
  type CalculatorNavigation,
} from "./registry/navigation";
export {
  parseCalculatorSearch,
  parseHubSearch,
  type HubReturn,
  type HubSearch,
} from "./registry/searchParams";
export { parseHubReturn } from "./registry/hubReturn";
export {
  frequentTools,
  hubHistoryState,
  hubReturnFocusId,
  isUnmodifiedPrimaryClick,
} from "./components/hub/discoveryNavigation";
export { prefetchCalculator, recalledHubResult, rememberHubResult } from "./components/hubModel";
export { PatientTransferNavigation } from "./components/calculatorCase";
export { PatientTransferProvider } from "./shared/components/calculator/patientTransferUI";
export {
  CalculatorQuickSearch,
  type QuickSearchDestination,
} from "./components/CalculatorQuickSearch";
export { CalculatorDocumentation } from "./shared/components/calculator/CalculatorDocumentation";
export {
  default as CalculatorLayout,
  type CalculatorLayoutProps,
} from "./shared/components/ui/CalculatorLayout";
export { default as ThemeToggle } from "./shared/components/ui/ThemeToggle";
export {
  ThemeProvider,
  useTheme,
  type Theme,
  type ThemeContextType,
} from "./shared/contexts/ThemeContext";
export {
  clearRecentCalculators,
  recordCalculatorOpened,
  toggleFavorite,
  useCalculatorPreferences,
  type CalculatorPreferences,
} from "./shared/lib/calculatorPreferences";
export { EmbeddedScoreCard, type EmbeddedScoreCardProps } from "./embedded-score-card";
export { scoreFieldLabel } from "./score-card-fields";
