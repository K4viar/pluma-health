import {
  CATALOG,
  canUseFuzzySearch,
  getFuzzySearchStatus,
  loadFuzzySearch,
  searchCatalog,
  subscribeFuzzySearchReady,
} from "../registry/catalog";
import { type HubReturn } from "../registry/searchParams";
import { useCalculatorPreferences } from "../shared/lib/calculatorPreferences";
import { Link, useRouterState } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  frequentTools,
  isQuickSearchShortcut,
  isUnmodifiedPrimaryClick,
} from "./hub/discoveryNavigation";
import { formatCategory } from "./hubModel";

export interface QuickSearchDestination {
  id: string;
  tool?: string | undefined;
  label: string;
  returnFocusTo?: HTMLElement | null;
}

export function CalculatorQuickSearch({
  hubReturn,
  onSelectDestination,
}: {
  hubReturn?: HubReturn | undefined;
  onSelectDestination?: ((destination: QuickSearchDestination) => boolean) | undefined;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const suppressCloseFocusRef = useRef(false);
  const hubFocusId = useRouterState({ select: (state) => state.location.state.hubFocusId });
  const preferences = useCalculatorPreferences();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const fuzzyStatus = useSyncExternalStore(
    subscribeFuzzySearchReady,
    getFuzzySearchStatus,
    () => "idle" as const,
  );
  const results = !isOpen
    ? []
    : query.trim()
      ? searchCatalog(CATALOG, { search: query, category: null })
      : frequentTools(preferences).map((entry) => ({ entry, approximate: false }));
  const wantsFuzzy = query.trim().length > 0 && canUseFuzzySearch(query);
  const searchingSuggestions =
    wantsFuzzy && results.length === 0 && (fuzzyStatus === "idle" || fuzzyStatus === "loading");
  const fuzzyFailed = wantsFuzzy && results.length === 0 && fuzzyStatus === "failed";
  const loadingPreferences = !query.trim() && !preferences.loaded && results.length === 0;
  useEffect(() => {
    if (isOpen && fuzzyStatus === "idle") {
      void loadFuzzySearch().catch(() => {});
    }
  }, [isOpen, fuzzyStatus]);
  const selectedIndex = Math.min(activeIndex, results.length - 1);
  const open = useCallback(() => {
    if (dialogRef.current?.open) return;
    const active = document.activeElement;
    openerRef.current =
      active instanceof HTMLElement && active !== document.body ? active : triggerRef.current;
    suppressCloseFocusRef.current = false;
    setQuery("");
    setActiveIndex(0);
    if (getFuzzySearchStatus() === "failed") {
      void loadFuzzySearch().catch(() => {});
    }
    dialogRef.current?.showModal();
    setIsOpen(true);
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      const editable =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          !!target.closest(
            'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
          ));
      // Never stack quick search over an open modal (e.g. NIHSS patient mode).
      const modalOpen =
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') !== null;
      if (!isQuickSearchShortcut(event, editable, modalOpen)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const closeFromBackdrop = (event: MouseEvent) => {
      if (event.target === dialog) dialog.close();
    };
    dialog.addEventListener("click", closeFromBackdrop);
    return () => dialog.removeEventListener("click", closeFromBackdrop);
  }, []);
  useEffect(() => {
    const viewport = window.visualViewport;
    const dialog = dialogRef.current;
    if (!isOpen || !viewport || !dialog) return undefined;
    const fit = () => {
      dialog.style.maxHeight = `${viewport.height * 0.85}px`;
      dialog.style.top = `${viewport.offsetTop}px`;
      dialog.style.bottom = `${window.innerHeight - viewport.height - viewport.offsetTop}px`;
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
      dialog.style.removeProperty("max-height");
      dialog.style.removeProperty("top");
      dialog.style.removeProperty("bottom");
    };
  }, [isOpen]);
  function setSearch(value: string) {
    setQuery(value);
    setActiveIndex(0);
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
  }
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={open}
        aria-keyshortcuts="Control+k Meta+k"
        className="btn-tactile btn-surface-press inline-flex min-h-10 cursor-pointer lg:min-h-8 items-center gap-1.5 rounded-md border border-clinical-border-strong bg-clinical-surface px-2.5 text-xs font-medium text-clinical-text hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
      >
        <Search className="size-3.5 text-clinical-muted" aria-hidden="true" /> Buscar
        <kbd
          aria-hidden="true"
          className="ml-1 hidden rounded-sm border border-clinical-border bg-clinical-surface-subtle px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-clinical-muted md:inline-flex"
        >
          Ctrl+K
        </kbd>
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby="quick-search-title"
        onCancel={(event) => {
          event.preventDefault();
          dialogRef.current?.close();
        }}
        onClose={() => {
          setIsOpen(false);
          const suppressFocus = suppressCloseFocusRef.current;
          suppressCloseFocusRef.current = false;
          if (suppressFocus) return;
          const target = openerRef.current?.isConnected ? openerRef.current : triggerRef.current;
          target?.focus();
        }}
        className="app-dialog-persistent mx-auto mt-[8dvh] mb-auto h-[min(34rem,85dvh)] w-[calc(100%_-_2rem)] max-w-lg overflow-hidden rounded-xl border border-[var(--clinical-border)] bg-[var(--clinical-surface)] p-0 text-clinical-text shadow-xl backdrop:bg-clinical-text/50 open:flex open:flex-col"
      >
        <div className="flex shrink-0 flex-col px-4 pt-2">
          <div className="flex items-center justify-between gap-2">
            <h2 id="quick-search-title" className="font-bold">
              Buscar calculadoras
            </h2>
            <button
              type="button"
              className="min-h-11 px-2"
              onClick={() => dialogRef.current?.close()}
            >
              Fechar
            </button>
          </div>
          <label htmlFor="quick-search-input" className="sr-only">
            Buscar calculadoras
          </label>
          <input
            ref={inputRef}
            id="quick-search-input"
            type="text"
            inputMode="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isOpen && results.length > 0}
            aria-controls="quick-search-results"
            aria-activedescendant={selectedIndex >= 0 ? resultId(selectedIndex) : undefined}
            autoComplete="off"
            maxLength={200}
            value={query}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.nativeEvent.isComposing ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                selectedIndex < 0
              )
                return;
              let next: number;
              switch (event.key) {
                case "ArrowDown":
                  next = (selectedIndex + 1) % results.length;
                  break;
                case "ArrowUp":
                  next = (selectedIndex + results.length - 1) % results.length;
                  break;
                case "Enter":
                  event.preventDefault();
                  resultsRef.current?.children[selectedIndex]?.querySelector("a")?.click();
                  return;
                default:
                  return;
              }
              event.preventDefault();
              setActiveIndex(next);
              resultsRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
            }}
            className="w-full rounded-lg border border-[var(--clinical-border)] bg-transparent p-3"
          />
          <p
            aria-live="polite"
            className="flex min-h-9 items-center py-2 text-sm text-clinical-muted"
          >
            {searchingSuggestions
              ? "Buscando…"
              : loadingPreferences
                ? "Carregando favoritas e recentes…"
                : fuzzyFailed
                  ? "0 resultados (sugestões aproximadas indisponíveis)"
                  : query.trim()
                    ? `${results.length} ${results.length === 1 ? "resultado" : "resultados"}`
                    : results.length
                      ? "Favoritas e recentes"
                      : "Digite o nome de uma ferramenta ou uma sigla."}
          </p>
        </div>
        {/* oxlint-disable jsx-a11y/prefer-tag-over-role -- Native selects cannot contain calculator links with modified-click behavior. */}
        <div
          ref={resultsRef}
          id="quick-search-results"
          role="listbox"
          aria-label="Calculadoras"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2"
        >
          {results.map(({ entry, approximate }, index) => (
            <div
              key={entry.key}
              id={resultId(index)}
              role="option"
              aria-selected={index === selectedIndex}
            >
              <Link
                to="/calculators/$calculatorId"
                params={{ calculatorId: entry.calculator.id }}
                search={{ tool: entry.tool?.id }}
                state={{ hubReturn, hubFocusId }}
                tabIndex={-1}
                onClick={(event) => {
                  if (!isUnmodifiedPrimaryClick(event)) return;
                  const returnFocusTo = openerRef.current?.isConnected
                    ? openerRef.current
                    : triggerRef.current;
                  const isIntercepted =
                    onSelectDestination?.({
                      id: entry.calculator.id,
                      tool: entry.tool?.id,
                      label: entry.name,
                      returnFocusTo,
                    }) ?? false;
                  if (isIntercepted) event.preventDefault();
                  suppressCloseFocusRef.current = true;
                  dialogRef.current?.close();
                }}
                className={`block min-h-11 rounded-lg border px-3 py-2 transition-[background-color,border-color,color] duration-[var(--motion-duration-fast)] hover:bg-clinical-bg ${index === selectedIndex ? "border-current bg-clinical-bg font-semibold" : "border-transparent"}`}
              >
                {entry.name}
                {approximate ? " — sugestão" : ""}
                <span className="block text-xs font-normal text-clinical-muted">
                  {entry.tool ? `${entry.calculator.name} · ` : ""}
                  {formatCategory(entry.calculator.category)}
                </span>
              </Link>
            </div>
          ))}
        </div>
        {/* oxlint-enable jsx-a11y/prefer-tag-over-role */}
        {query.trim() && !results.length && !searchingSuggestions ? (
          <div className="flex h-14 shrink-0 flex-wrap items-center gap-2 px-4">
            <button
              type="button"
              className="min-h-11 rounded-md px-2 text-sm font-semibold text-sage-800 hover:underline dark:text-sage-200"
              onClick={() => {
                setSearch("");
                inputRef.current?.focus();
              }}
            >
              Limpar busca
            </button>
            {fuzzyFailed ? (
              <button
                type="button"
                className="min-h-11 rounded-md px-2 text-sm font-medium text-clinical-muted hover:text-clinical-text hover:underline"
                onClick={() => {
                  void loadFuzzySearch().catch(() => {});
                }}
              >
                Tentar sugestões novamente
              </button>
            ) : null}
          </div>
        ) : null}
      </dialog>
    </>
  );
}

const resultId = (index: number) => `quick-search-option-${index}`;
