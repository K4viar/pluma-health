import {
  CALCULATOR_INTENT_LABELS,
  CATALOG,
  NAVIGATION_CATEGORY_LABELS,
  canUseFuzzySearch,
  clearRecentCalculators,
  hubHistoryState,
  hubReturnFocusId,
  parseHubSearch,
  getFuzzySearchStatus,
  isUnmodifiedPrimaryClick,
  loadFuzzySearch,
  parseHubReturn,
  prefetchCalculator,
  recalledHubResult,
  rememberHubResult,
  prepareCatalogSearch,
  subscribeFuzzySearchReady,
  useCalculatorPreferences,
  type HubReturn,
  type HubSearch,
} from "@pluma/medcalc-ui";
import { getRouteApi, Link, useLocation } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { SlidingIndicator } from "@pluma/ui";
import { Button, EmptyState, Field, Input, Select } from "../../components/ui/primitives";
import { CalculatorFavoriteButton } from "./calculator-favorite-button";

const route = getRouteApi("/calculators");
const viewLabels = { all: "Todas", favorites: "Favoritas", recent: "Recentes" };

export function MedCalcHubPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const state = useLocation({ select: (location) => location.state });
  const preferences = useCalculatorPreferences();
  const query = search.q ?? "";
  const view = search.view ?? "all";
  const inputRef = useRef<HTMLInputElement>(null);
  const fuzzyStatus = useSyncExternalStore(
    subscribeFuzzySearchReady,
    getFuzzySearchStatus,
    () => "idle" as const,
  );
  const fuzzyReady = fuzzyStatus === "ready";
  const wantsFuzzy = canUseFuzzySearch(query);
  useEffect(() => {
    if (wantsFuzzy && fuzzyStatus === "idle") void loadFuzzySearch().catch(() => {});
  }, [wantsFuzzy, fuzzyStatus]);

  const favorites = useMemo(() => new Set(preferences.favorites), [preferences.favorites]);
  const recentOrder = useMemo(
    () => new Map(preferences.recent.map(({ key }, index) => [key, index])),
    [preferences.recent],
  );
  const candidates = useMemo(() => {
    if (view === "favorites") return CATALOG.filter(({ key }) => favorites.has(key));
    if (view === "recent") return CATALOG.filter(({ key }) => recentOrder.has(key));
    return CATALOG;
  }, [view, favorites, recentOrder]);
  const results = useMemo(() => {
    const matches = prepareCatalogSearch(candidates, query, {
      allowsFuzzy: fuzzyReady,
    })({
      category: search.category ?? null,
      intent: search.intent ?? null,
      includeGroups: view !== "all",
    });
    if (view !== "recent" || query.trim()) return matches;
    return matches.toSorted(
      (first, second) =>
        (recentOrder.get(first.entry.key) ?? Infinity) -
        (recentOrder.get(second.entry.key) ?? Infinity),
    );
  }, [candidates, query, search.category, search.intent, view, recentOrder, fuzzyReady]);

  const hubReturn = parseHubReturn(state.hubReturn);
  const [recalledFocusId] = useState(() => {
    const recalledKey = recalledHubResult(search);
    return recalledKey ? hubReturnFocusId(hubReturn, recalledKey) : undefined;
  });
  const focusId = state.hubFocusId ?? recalledFocusId;
  useEffect(() => {
    if (focusId) document.getElementById(focusId)?.focus();
  }, [focusId]);

  function setFilters(patch: HubSearch) {
    void navigate({
      search: (previous) => ({ ...previous, ...patch }),
      replace: true,
      resetScroll: false,
      state: {},
    });
  }

  function resetFilters() {
    void navigate({ search: {}, replace: true, resetScroll: false, state: {} });
    inputRef.current?.focus();
  }

  const hasFilters = Boolean(query || search.category || search.intent || view !== "all");
  const searchingSuggestions =
    wantsFuzzy && (fuzzyStatus === "idle" || fuzzyStatus === "loading") && results.length === 0;
  const fuzzyFailed = wantsFuzzy && fuzzyStatus === "failed" && results.length === 0;
  const loadingPreferences = !preferences.loaded && view !== "all" && results.length === 0;
  const aboutState = { hubAboutSearch: search, hubReturn, hubFocusId: focusId };

  return (
    <section
      className="mx-auto max-w-6xl space-y-3 text-clinical-text"
      aria-labelledby="medcalc-title"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1
            id="medcalc-title"
            className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] sm:text-3xl"
          >
            MedCalc
          </h1>
          <p className="mt-1 text-sm text-clinical-muted">
            Calculadoras, escores e conversões para a prática clínica.
          </p>
        </div>
        <Link
          to="/calculators/about"
          state={aboutState}
          className="inline-flex min-h-10 items-center rounded-md text-sm font-medium text-clinical-primary underline underline-offset-4"
        >
          Sobre o MedCalc
        </Link>
      </header>

      <div className="soft-shadow grid gap-2.5 rounded-lg border border-clinical-border bg-clinical-surface p-3">
        <Field label="Buscar calculadoras">
          <span className="relative block">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-clinical-muted"
              aria-hidden="true"
            />
            <Input
              ref={inputRef}
              type="search"
              placeholder="Nome ou sigla, como HEART"
              maxLength={200}
              value={query}
              className="pl-9"
              onChange={(event) => setFilters({ q: event.target.value || undefined })}
            />
          </span>
        </Field>
        <div
          role="group"
          aria-label="Exibir calculadoras"
          className="relative flex flex-wrap gap-1 rounded-lg bg-clinical-surface-subtle p-1"
        >
          <SlidingIndicator
            activeKey={view}
            className="rounded-md bg-clinical-surface-elevated soft-shadow"
          />
          {(Object.entries(viewLabels) as Array<[keyof typeof viewLabels, string]>).map(
            ([value, label]) => (
              <Button
                key={value}
                data-slide-key={value}
                type="button"
                variant="ghost"
                className={`relative z-10 ${view === value ? "font-semibold text-clinical-text" : "text-clinical-muted"}`}
                aria-pressed={view === value}
                onClick={() => setFilters({ view: value === "all" ? undefined : value })}
              >
                {label}
              </Button>
            ),
          )}
        </div>
        <details open={Boolean(search.category || search.intent)}>
          <summary className="flex min-h-10 cursor-pointer items-center text-sm font-medium">
            Filtrar
            {search.category || search.intent
              ? ` \u00b7 ${(search.category ? 1 : 0) + (search.intent ? 1 : 0)} ativo${search.category && search.intent ? "s" : ""}`
              : ""}
          </summary>
          <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
            <Field label="Categoria">
              <Select
                value={search.category ?? ""}
                onChange={(event) =>
                  setFilters({
                    category: parseHubSearch({ category: event.target.value }).category,
                  })
                }
              >
                <option value="">Todas as categorias</option>
                {Object.entries(NAVIGATION_CATEGORY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Finalidade clínica">
              <Select
                value={search.intent ?? ""}
                onChange={(event) =>
                  setFilters({
                    intent: parseHubSearch({ intent: event.target.value }).intent,
                  })
                }
              >
                <option value="">Todas as finalidades</option>
                {Object.entries(CALCULATOR_INTENT_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            {view === "recent" && preferences.recent.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                className="justify-self-start"
                onClick={() => void clearRecentCalculators()}
              >
                Limpar histórico
              </Button>
            ) : null}
          </div>
        </details>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <output className="block text-sm text-clinical-muted">
          {loadingPreferences
            ? view === "favorites"
              ? "Carregando favoritas…"
              : "Carregando recentes…"
            : searchingSuggestions
              ? "Buscando…"
              : fuzzyFailed
                ? "0 resultados (sugestões aproximadas indisponíveis)"
                : `${results.length} ${results.length === 1 ? "resultado" : "resultados"}`}
        </output>
        <div className="flex flex-wrap gap-1">
          {fuzzyFailed ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => void loadFuzzySearch().catch(() => {})}
            >
              Tentar sugestões novamente
            </Button>
          ) : null}
          {hasFilters ? (
            <Button type="button" variant="ghost" onClick={resetFilters}>
              Limpar filtros
            </Button>
          ) : null}
        </div>
      </div>

      {results.length === 0 ? (
        <EmptyState>
          {loadingPreferences
            ? view === "favorites"
              ? "Carregando suas calculadoras favoritas…"
              : "Carregando suas calculadoras recentes…"
            : searchingSuggestions
              ? "Buscando calculadoras…"
              : candidates.length === 0 && view === "favorites"
                ? "Marque uma calculadora com a estrela para encontrá-la aqui."
                : candidates.length === 0 && view === "recent"
                  ? "As calculadoras abertas recentemente aparecerão aqui."
                  : "Nenhuma calculadora corresponde à busca e aos filtros selecionados."}
        </EmptyState>
      ) : (
        <ul className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {results.map(({ entry, approximate }) => {
            const destination: HubReturn = { search, entryKey: entry.key };
            const id = hubReturnFocusId(destination, entry.key);
            const prefetch = () => void prefetchCalculator(entry.calculator.id);
            return (
              <li
                key={entry.key}
                className="soft-shadow relative flex flex-col gap-2 rounded-lg border border-clinical-border bg-clinical-surface p-3 transition-[border-color,transform,box-shadow] duration-[var(--motion-duration-fast)] hover:-translate-y-0.5 hover:border-clinical-border-strong active:translate-y-0 active:scale-[0.99]"
              >
                <Link
                  id={id}
                  to="/calculators/$calculatorId"
                  params={{ calculatorId: entry.calculator.id }}
                  search={{ tool: entry.tool?.id }}
                  state={hubHistoryState({ hubFocusId: id }, destination)}
                  onMouseEnter={prefetch}
                  onFocus={prefetch}
                  onClick={(event) => {
                    if (isUnmodifiedPrimaryClick(event)) rememberHubResult(search, entry.key);
                  }}
                  className="mr-9 block rounded-sm after:absolute after:inset-0 after:rounded-lg text-[15px] leading-snug font-semibold tracking-[-0.015em] text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4"
                >
                  {entry.name}
                  {approximate ? (
                    <span className="ml-2 text-xs font-normal text-clinical-muted"> Sugestão</span>
                  ) : null}
                </Link>
                <div className="absolute top-2 right-2 z-10">
                  <CalculatorFavoriteButton
                    entryKey={entry.key}
                    name={entry.name}
                    favorite={favorites.has(entry.key)}
                    loading={!preferences.loaded}
                  />
                </div>
                <p className="text-sm leading-relaxed text-clinical-muted">{entry.description}</p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
