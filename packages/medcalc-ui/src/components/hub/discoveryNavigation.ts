import { CATALOG_BY_KEY } from "../../registry/catalog";
import type { HubReturn, HubSearch } from "../../registry/searchParams";
import type { CalculatorPreferences } from "../../shared/lib/calculatorPreferences";
import type { HistoryState } from "@tanstack/history";

declare module "@tanstack/history" {
  interface HistoryState {
    hubFocusId?: string | undefined;
    hubAboutSearch?: HubSearch | undefined;
  }
}

type Click = {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

export function isUnmodifiedPrimaryClick(event: Click) {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

export function hubHistoryState<T extends HistoryState>(
  state: T,
  hubReturn: HubReturn,
): T & { hubReturn: HubReturn } {
  return { ...state, hubReturn };
}

export function frequentTools(preferences: CalculatorPreferences) {
  const keys = [
    ...new Set([...preferences.favorites, ...preferences.recent.map(({ key }) => key)]),
  ];
  return keys
    .flatMap((key) => {
      const entry = CATALOG_BY_KEY.get(key);
      return entry ? [entry] : [];
    })
    .slice(0, 4);
}

export function isQuickSearchShortcut(
  event: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key">,
  editable: boolean,
  modalOpen = false,
) {
  return (
    !modalOpen &&
    !editable &&
    !event.altKey &&
    !event.shiftKey &&
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "k"
  );
}

export function shouldFocusQuickSearchResults(key: string, modified: boolean, count: number) {
  return !modified && count > 0 && (key === "Enter" || key === "ArrowDown");
}

export function hubReturnFocusId(context: HubReturn | undefined, entryKey: string) {
  return `${context?.origin === "frequent" ? "frequent" : "result"}-${entryKey}`;
}
