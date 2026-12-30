import type Fuse from "fuse.js";
import { METADATA } from "./calculators";
import type { CalculatorCategory, CalculatorMetadata, CalculatorTool } from "./contracts";
import {
  formatCalculatorIntent,
  formatNavigationCategory,
  getCalculatorNavigation,
  getNavigationCategoriesForCalculator,
  type CalculatorIntent,
} from "./navigation";
import { normalizeSearchText } from "@pluma/medcalc-core/shared/lib/searchText";

export interface CatalogEntry {
  key: string;
  calculator: CalculatorMetadata;
  tool?: CalculatorTool;
  name: string;
  description: string;
  aliases: string[];
  categories: CalculatorCategory[];
  intents: CalculatorIntent[];
}

export function catalogKey(calculatorId: string, toolId?: string): string {
  return toolId ? `${calculatorId}/${toolId}` : calculatorId;
}

export function createCatalog(calculators: readonly CalculatorMetadata[]): CatalogEntry[] {
  return calculators.flatMap((calculator) => {
    const navigation = getCalculatorNavigation(calculator);
    const base = {
      calculator,
      categories: getNavigationCategoriesForCalculator(calculator),
      intents: navigation.intents,
    };
    return [
      {
        ...base,
        key: calculator.id,
        name: calculator.name,
        description: calculator.description,
        aliases: [...calculator.tags, ...navigation.searchAliases],
      },
      ...(calculator.tools ?? []).map((tool) => ({
        ...base,
        key: catalogKey(calculator.id, tool.id),
        tool,
        name: tool.name,
        description: tool.description,
        aliases: tool.tags,
      })),
    ];
  });
}

export const CATALOG = createCatalog(Object.values(METADATA));
export const CATALOG_BY_KEY = new Map(CATALOG.map((entry) => [entry.key, entry]));
const collator = new Intl.Collator("pt-BR", { sensitivity: "base", numeric: true });
const stopWords = new Set([
  "a",
  "as",
  "o",
  "os",
  "de",
  "da",
  "das",
  "do",
  "dos",
  "e",
  "em",
  "na",
  "no",
  "para",
  "por",
]);

export function searchTerms(query: string): string[] {
  return normalizeSearchText(query)
    .split(" ")
    .filter((term) => term && !stopWords.has(term));
}

interface SearchDocument {
  entry: CatalogEntry;
  names: string[];
  nameTokens: string[];
  textTokens: string[];
  contextTokens: string[];
}

function documentFor(entry: CatalogEntry): SearchDocument {
  const names = [entry.name, ...entry.aliases].map(normalizeSearchText);
  return {
    entry,
    names,
    nameTokens: searchTerms(names.join(" ")),
    textTokens: searchTerms(entry.description),
    contextTokens: searchTerms(
      [
        entry.tool ? entry.calculator.name : "",
        ...entry.categories.map(formatNavigationCategory),
        ...entry.intents.map(formatCalculatorIntent),
      ].join(" "),
    ),
  };
}

const documents = new WeakMap<CatalogEntry, SearchDocument>();
function getDocument(entry: CatalogEntry): SearchDocument {
  let document = documents.get(entry);
  if (!document) {
    document = documentFor(entry);
    documents.set(entry, document);
  }
  return document;
}

function includesToken(tokens: readonly string[], term: string): boolean {
  return tokens.some((token) => token === term || (term.length >= 4 && token.startsWith(term)));
}

function rank(document: SearchDocument, query: string, terms: string[]): number {
  if (!terms.length) return 0;
  if (document.names.includes(query)) return 100;
  if (
    terms.length === 1 &&
    query.length >= 4 &&
    document.names.some((name) => name.length <= 24 && name.replaceAll(" ", "") === query)
  )
    return 95;
  if (terms.every((term) => includesToken(document.nameTokens, term))) return 80;
  if (terms.length === 1 && query.length <= 3) {
    return query.length === 3 && document.nameTokens.some((token) => token.startsWith(query))
      ? 70
      : 0;
  }
  if (terms.every((term) => includesToken([...document.nameTokens, ...document.textTokens], term)))
    return 55;
  if (
    terms.every((term) =>
      includesToken(
        [...document.nameTokens, ...document.textTokens, ...document.contextTokens],
        term,
      ),
    )
  )
    return 25;
  return 0;
}

export interface CatalogFilters {
  search: string;
  category: CalculatorCategory | null;
  intent?: CalculatorIntent | null;
  includeGroups?: boolean;
}

export interface CatalogResult {
  entry: CatalogEntry;
  approximate: boolean;
}

type FuseConstructor = typeof Fuse;

export type FuzzySearchStatus = "idle" | "loading" | "ready" | "failed";

let loadedFuse: FuseConstructor | null = null;
let fuseLoadPromise: Promise<FuseConstructor> | null = null;
let fuzzySearchStatus: FuzzySearchStatus = "idle";
const fuzzyReadyListeners = new Set<() => void>();
const fuzzyIndexes = new WeakMap<readonly CatalogEntry[], Fuse<SearchDocument>>();

function notifyFuzzyReadyListeners() {
  for (const listener of fuzzyReadyListeners) listener();
}

export function getFuzzySearchStatus(): FuzzySearchStatus {
  return fuzzySearchStatus;
}

export function isFuzzySearchReady(): boolean {
  return loadedFuse !== null;
}

export function canUseFuzzySearch(search: string): boolean {
  const terms = searchTerms(search);
  return terms.length > 0 && !terms.some((term) => term.length < 5);
}

export function loadFuzzySearch(
  loader: () => Promise<{ default: FuseConstructor }> = () => import("fuse.js"),
): Promise<void> {
  if (loadedFuse) return Promise.resolve();
  if (!fuseLoadPromise) {
    fuzzySearchStatus = "loading";
    notifyFuzzyReadyListeners();
    fuseLoadPromise = loader()
      .then((module) => {
        loadedFuse = module.default;
        fuzzySearchStatus = "ready";
        notifyFuzzyReadyListeners();
        return loadedFuse;
      })
      .catch((error) => {
        fuseLoadPromise = null;
        fuzzySearchStatus = "failed";
        notifyFuzzyReadyListeners();
        throw error;
      });
  }
  return fuseLoadPromise.then(() => undefined);
}

export function subscribeFuzzySearchReady(listener: () => void): () => void {
  fuzzyReadyListeners.add(listener);
  return () => {
    fuzzyReadyListeners.delete(listener);
  };
}

export interface PrepareCatalogSearchOptions {
  allowsFuzzy?: boolean;
}

export function searchCatalog(
  entries: readonly CatalogEntry[],
  filters: CatalogFilters,
): CatalogResult[] {
  return prepareCatalogSearch(entries, filters.search)(filters);
}

export function prepareCatalogSearch(
  entries: readonly CatalogEntry[],
  search: string,
  options: PrepareCatalogSearchOptions = {},
) {
  const allowsFuzzy = options.allowsFuzzy ?? true;
  const query = normalizeSearchText(search);
  const terms = searchTerms(query);
  const ranked = query
    ? entries
        .map((entry) => ({ entry, rank: rank(getDocument(entry), query, terms) }))
        .filter((result) => result.rank > 0)
        .toSorted((a, b) => b.rank - a.rank || collator.compare(a.entry.name, b.entry.name))
    : [];
  const alphabetical = query
    ? []
    : [...entries].toSorted((a, b) => collator.compare(a.name, b.name));
  let fuzzyMatches: ReturnType<Fuse<SearchDocument>["search"]> | undefined;

  return (filters: Omit<CatalogFilters, "search">): CatalogResult[] => {
    const eligible = (entry: CatalogEntry) =>
      (!filters.category || entry.categories.includes(filters.category)) &&
      (!filters.intent || entry.intents.includes(filters.intent));
    if (!query && search.trim()) return [];
    if (!query)
      return alphabetical
        .filter(
          (entry) =>
            eligible(entry) &&
            (filters.includeGroups || entry.tool || !entry.calculator.tools?.length),
        )
        .map((entry) => ({ entry, approximate: false }));

    if (ranked.length) {
      const matches = ranked.filter(({ entry }) => eligible(entry));
      const memberParents = new Set(
        matches.filter(({ entry }) => entry.tool).map(({ entry }) => entry.calculator.id),
      );
      return matches
        .filter(
          ({ entry }) =>
            filters.includeGroups || entry.tool || !memberParents.has(entry.calculator.id),
        )
        .map(({ entry }) => ({ entry, approximate: false }));
    }
    if (!allowsFuzzy || !loadedFuse || !terms.length || terms.some((term) => term.length < 5))
      return [];
    let fuzzy = fuzzyIndexes.get(entries);
    if (!fuzzy) {
      fuzzy = new loadedFuse(entries.map(getDocument), {
        keys: ["names"],
        threshold: 0.25,
        ignoreLocation: true,
        includeScore: true,
        includeMatches: true,
      });
      fuzzyIndexes.set(entries, fuzzy);
    }
    const suggestions = (fuzzyMatches ??= fuzzy.search(query)).filter(
      ({ item, matches }) =>
        eligible(item.entry) &&
        matches?.some((match) => searchTerms(match.value ?? "").length <= terms.length),
    );
    const memberParents = new Set(
      suggestions.filter(({ item }) => item.entry.tool).map(({ item }) => item.entry.calculator.id),
    );
    return suggestions
      .filter(({ item }) => item.entry.tool || !memberParents.has(item.entry.calculator.id))
      .slice(0, 8)
      .map(({ item }) => ({ entry: item.entry, approximate: true }));
  };
}
