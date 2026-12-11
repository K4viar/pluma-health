import { beforeEach, expect, test } from "bun:test";
import { readFavoriteRxIds, toggleFavoriteRxId } from "../src/lib/rx-preferences";

const storage = new Map<string, string>();
const listeners = new Map<string, Set<EventListener>>();

const mockWindow = {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  },
  addEventListener: (event: string, listener: EventListener) => {
    const group = listeners.get(event) ?? new Set<EventListener>();
    group.add(listener);
    listeners.set(event, group);
  },
  removeEventListener: (event: string, listener: EventListener) => {
    listeners.get(event)?.delete(listener);
  },
  dispatchEvent: (event: Event) => {
    for (const listener of listeners.get(event.type) ?? []) {
      listener(event);
    }
    return true;
  },
};

beforeEach(() => {
  Object.defineProperty(globalThis, "window", { value: mockWindow, configurable: true });
  storage.clear();
  listeners.clear();
});

test("toggles, deduplicates, and persists favorite Rx protocol IDs", () => {
  expect(readFavoriteRxIds()).toEqual([]);
  toggleFavoriteRxId("ref-alergias");
  toggleFavoriteRxId("ref-gota");
  expect(readFavoriteRxIds()).toEqual(["ref-gota", "ref-alergias"]);

  toggleFavoriteRxId("ref-alergias");
  expect(readFavoriteRxIds()).toEqual(["ref-gota"]);
});

test("recovers gracefully from corrupt storage payload", () => {
  storage.set("pluma-rx-favorites", "{not-json");
  expect(readFavoriteRxIds()).toEqual([]);

  storage.set("pluma-rx-favorites", JSON.stringify(["ref-gota", "ref-gota", " "]));
  expect(readFavoriteRxIds()).toEqual(["ref-gota"]);
});
