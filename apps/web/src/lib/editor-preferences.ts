import { Schema, Struct } from "effect";
import { useSyncExternalStore } from "react";

const preferencesSchema = Schema.Struct({
  fontSize: Schema.Literals(["compact", "normal", "comfortable"]),
  lineHeight: Schema.Literals(["compact", "normal", "relaxed"]),
  readingWidth: Schema.Literals(["comfortable", "full"]),
  showWordCount: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));
export type EditorPreferences = typeof preferencesSchema.Type;
export type ClinicalMacro = {
  id: string;
  trigger: string;
  label: string;
  text: string;
  builtin?: boolean;
  revision?: string;
};

export const DEFAULT_EDITOR_PREFERENCES: EditorPreferences = {
  fontSize: "normal",
  lineHeight: "normal",
  readingWidth: "full",
  showWordCount: true,
};

export const DEFAULT_CLINICAL_MACROS: readonly ClinicalMacro[] = [
  {
    id: "id",
    trigger: ";id",
    label: "Identificação",
    text: "Identificação:",
    builtin: true,
  },
  { id: "motivo", trigger: ";motivo", label: "Motivo", text: "Motivo:", builtin: true },
  { id: "ef", trigger: ";ef", label: "Exame físico", text: "Exame físico:", builtin: true },
  { id: "conduta", trigger: ";conduta", label: "Conduta", text: "Conduta:", builtin: true },
];

export function normalizeMacroTrigger(raw: string): string {
  return (
    ";" +
    raw
      .trim()
      .normalize("NFD")
      .toLowerCase()
      .replace(/[^a-z0-9_-]/gu, "")
  );
}

function createLocalStore<T>(key: string, defaults: T, decode: (raw: string) => T) {
  let previousRaw: string | null = null;
  let snapshot = defaults;
  const eventName = `${key}:change`;
  const getDefaults = () => defaults;

  function getSnapshot() {
    let raw: string | null;
    try {
      raw = window.localStorage.getItem(key);
    } catch {
      return snapshot;
    }
    if (raw !== previousRaw) {
      previousRaw = raw;
      try {
        snapshot = raw === null ? defaults : decode(raw);
      } catch {
        snapshot = defaults;
      }
    }
    return snapshot;
  }

  function subscribe(notify: () => void) {
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) notify();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(eventName, notify);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(eventName, notify);
    };
  }

  function write(value: T) {
    window.localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new Event(eventName));
  }

  function reset() {
    window.localStorage.removeItem(key);
    window.dispatchEvent(new Event(eventName));
  }

  return { getSnapshot, getDefaults, subscribe, write, reset };
}

const preferencesStore = createLocalStore(
  "pluma-editor-preferences",
  DEFAULT_EDITOR_PREFERENCES,
  (raw) => Schema.decodeUnknownSync(preferencesSchema)(JSON.parse(raw)),
);
function updatePreferences(patch: Partial<EditorPreferences>) {
  preferencesStore.write({ ...preferencesStore.getSnapshot(), ...patch });
}

export function useEditorPreferences() {
  const preferences = useSyncExternalStore(
    preferencesStore.subscribe,
    preferencesStore.getSnapshot,
    preferencesStore.getDefaults,
  );
  return { preferences, updatePreferences, resetPreferences: preferencesStore.reset };
}
