import { Schema } from "effect";
import { useSyncExternalStore } from "react";

const STORAGE_KEY = "pluma-rx-favorites";
const CHANGE_EVENT = `${STORAGE_KEY}:change`;
const EMPTY_FAVORITES: readonly string[] = [];
const idListSchema = Schema.Array(Schema.String);

let previousRaw: string | null = null;
let cachedSnapshot: readonly string[] = EMPTY_FAVORITES;

function decodeFavoriteIds(raw: string): readonly string[] {
  const decoded = Schema.decodeUnknownSync(idListSchema)(JSON.parse(raw));
  return [...new Set(decoded.map((item) => item.trim()).filter(Boolean))];
}

export function readFavoriteRxIds(): readonly string[] {
  if (typeof window === "undefined") return EMPTY_FAVORITES;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return cachedSnapshot;
  }
  if (raw !== previousRaw) {
    previousRaw = raw;
    try {
      cachedSnapshot = raw === null ? EMPTY_FAVORITES : decodeFavoriteIds(raw);
    } catch {
      cachedSnapshot = EMPTY_FAVORITES;
    }
  }
  return cachedSnapshot;
}

function subscribe(notify: () => void) {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) notify();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, notify);
  };
}

export function toggleFavoriteRxId(protocolId: string): readonly string[] {
  const trimmed = protocolId.trim();
  const current = readFavoriteRxIds();
  if (!trimmed) return current;
  const next = current.includes(trimmed)
    ? current.filter((item) => item !== trimmed)
    : [trimmed, ...current];
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event(CHANGE_EVENT));
    } catch {
      cachedSnapshot = next;
    }
  }
  return next;
}

export function useFavoriteRxProtocols() {
  const ids = useSyncExternalStore(subscribe, readFavoriteRxIds, () => EMPTY_FAVORITES);
  const favoriteIds = new Set(ids);
  return {
    favoriteIds,
    isFavorite: (protocolId: string) => favoriteIds.has(protocolId),
    toggleFavorite: (protocolId: string) => {
      toggleFavoriteRxId(protocolId);
    },
  };
}
