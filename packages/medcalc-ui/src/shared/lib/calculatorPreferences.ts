import { useSyncExternalStore } from "react";
import { CATALOG_BY_KEY } from "../../registry/catalog";

export interface CalculatorPreferences {
  favorites: string[];
  recent: { key: string; openedAt: number }[];
}

export interface CalculatorPreferencesState extends CalculatorPreferences {
  /** False until the persisted preferences have been read at least once. */
  loaded: boolean;
}

const storageKey = "medcalc-tools";
const emptyPreferences: CalculatorPreferences = { favorites: [], recent: [] };
const emptyPreferencesState: CalculatorPreferencesState = { ...emptyPreferences, loaded: false };
const listeners = new Set<() => void>();

function decodePreferences(raw: unknown): CalculatorPreferences {
  if (!raw || typeof raw !== "object") return emptyPreferences;
  const favorites =
    "favorites" in raw && Array.isArray(raw.favorites)
      ? raw.favorites.filter(
          (key): key is string => typeof key === "string" && CATALOG_BY_KEY.has(key),
        )
      : [];
  const recent: CalculatorPreferences["recent"] = [];
  if ("recent" in raw && Array.isArray(raw.recent))
    for (const item of raw.recent) {
      if (
        item &&
        typeof item === "object" &&
        typeof item.key === "string" &&
        CATALOG_BY_KEY.has(item.key) &&
        typeof item.openedAt === "number" &&
        Number.isFinite(item.openedAt) &&
        !recent.some(({ key }) => key === item.key)
      ) {
        recent.push({ key: item.key, openedAt: item.openedAt });
      }
    }
  return {
    favorites: [...new Set(favorites)],
    recent: recent.toSorted((a, b) => b.openedAt - a.openedAt).slice(0, 12),
  };
}

export function parsePreferences(value: string | null): CalculatorPreferences {
  try {
    return decodePreferences(JSON.parse(value ?? "null"));
  } catch {
    return emptyPreferences;
  }
}

function readLegacy(): string | null | undefined {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return undefined;
  }
}

type Edit = (current: CalculatorPreferences) => CalculatorPreferences;
const pending: Edit[] = [];
let stored = parsePreferences(readLegacy() ?? null);
let loaded = false;
let snapshot: CalculatorPreferencesState = { ...stored, loaded };
let observedMarker: number | undefined;
let connected = false;
let queue = Promise.resolve();
let channel: BroadcastChannel | undefined;

function publish() {
  snapshot = { ...pending.reduce((current, edit) => edit(current), stored), loaded };
  listeners.forEach((listener) => listener());
}

type Saved = { epoch: number; preferences: CalculatorPreferences };
function savedRecord(value: unknown): Saved {
  if (
    !value ||
    typeof value !== "object" ||
    !("epoch" in value) ||
    typeof value.epoch !== "number" ||
    !Number.isSafeInteger(value.epoch) ||
    value.epoch < 1
  )
    throw new Error("Invalid preferences");
  return { epoch: value.epoch, preferences: decodePreferences(value) };
}

function synchronize(write: boolean) {
  const task = async () => {
    try {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(storageKey, 1);
        open.addEventListener("upgradeneeded", () => open.result.createObjectStore("preferences"));
        open.addEventListener("success", () => resolve(open.result));
        open.addEventListener("error", () => reject(open.error));
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = database.transaction("preferences", "readwrite");
          const store = tx.objectStore("preferences");
          const request = store.get("current");
          let next: Saved;
          let applied = 0;
          let newEpoch = false;
          request.addEventListener("success", () => {
            try {
              const raw: unknown = request.result;
              const marker = readLegacy();
              if (raw === undefined) {
                if (marker === undefined) {
                  tx.abort();
                  return;
                }
                next = { epoch: 1, preferences: parsePreferences(marker) };
                newEpoch = true;
              } else {
                next = savedRecord(raw);
                if (marker === null && observedMarker === next.epoch) {
                  next = { epoch: next.epoch + 1, preferences: emptyPreferences };
                  newEpoch = true;
                }
              }
              if (write) {
                applied = pending.length;
                next.preferences = pending.reduce(
                  (current, edit) => edit(current),
                  next.preferences,
                );
              }
              if (newEpoch || applied > 0)
                store.put({ epoch: next.epoch, ...next.preferences }, "current");
            } catch {
              tx.abort();
            }
          });
          tx.addEventListener("abort", () => reject(tx.error));
          tx.addEventListener("complete", () => {
            stored = next.preferences;
            loaded = true;
            pending.splice(0, applied);
            if (newEpoch) {
              try {
                localStorage.setItem(storageKey, String(next.epoch));
              } catch {
                observedMarker = undefined;
              }
            }
            if (readLegacy() === String(next.epoch)) observedMarker = next.epoch;
            publish();
            // eslint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is scoped by origin and has no targetOrigin parameter.
            if (newEpoch || applied > 0) channel?.postMessage(null);
            resolve();
          });
        });
      } finally {
        database.close();
      }
    } finally {
      if (!loaded) {
        loaded = true;
        publish();
      }
    }
  };
  queue = queue.then(task).catch(() => {});
  return queue;
}

function update(edit: Edit) {
  connect();
  pending.push(edit);
  publish();
  return synchronize(true);
}

function connect() {
  if (connected || typeof window === "undefined") return;
  connected = true;
  try {
    channel = new BroadcastChannel(storageKey);
    channel.addEventListener("message", () => {
      if (listeners.size) void synchronize(false);
    });
  } catch {
    channel = undefined;
  }
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== storageKey) return;
    try {
      if (event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    void synchronize(false);
  });
}

function subscribe(notify: () => void) {
  connect();
  if (!listeners.size) void synchronize(false);
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useCalculatorPreferences() {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => emptyPreferencesState,
  );
}

export function toggleFavorite(key: string) {
  if (!CATALOG_BY_KEY.has(key)) return Promise.resolve();
  return update((current) => ({
    ...current,
    favorites: current.favorites.includes(key)
      ? current.favorites.filter((item) => item !== key)
      : [...current.favorites, key],
  }));
}

export function recordCalculatorOpened(key: string) {
  if (!CATALOG_BY_KEY.has(key)) return Promise.resolve();
  const openedAt = Date.now();
  return update((current) => ({
    ...current,
    recent: [{ key, openedAt }, ...current.recent.filter((item) => item.key !== key)].slice(0, 12),
  }));
}

export function clearRecentCalculators() {
  return update((current) => ({ ...current, recent: [] }));
}
