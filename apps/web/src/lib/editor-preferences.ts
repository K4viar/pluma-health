import { newId } from "@pluma/shared/ids";
import { Schema, Struct } from "effect";
import { useSyncExternalStore } from "react";

const preferencesSchema = Schema.Struct({
  fontSize: Schema.Literals(["compact", "normal", "comfortable"]),
  lineHeight: Schema.Literals(["compact", "normal", "relaxed"]),
  readingWidth: Schema.Literals(["comfortable", "full"]),
  showWordCount: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));
const macroSchema = Schema.Struct({
  id: Schema.String,
  trigger: Schema.String,
  label: Schema.String,
  text: Schema.String,
  builtin: Schema.optional(Schema.Boolean),
}).mapFields(Struct.map(Schema.mutableKey));
const macroListSchema = Schema.Array(Schema.Unknown);

export type EditorPreferences = typeof preferencesSchema.Type;
export type ClinicalMacro = typeof macroSchema.Type;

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
    text: "Identificação conferida. Sem alterações cadastrais.",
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
const macrosStore = createLocalStore("pluma-clinical-macros", DEFAULT_CLINICAL_MACROS, (raw) => {
  const macros = new Map(DEFAULT_CLINICAL_MACROS.map((macro) => [macro.trigger, macro]));
  const ids = new Set(DEFAULT_CLINICAL_MACROS.map(({ id }) => id));

  for (const item of Schema.decodeUnknownSync(macroListSchema)(JSON.parse(raw))) {
    const result = Schema.decodeUnknownOption(macroSchema)(item);
    if (result._tag === "None") continue;
    const { id, trigger: rawTrigger, label, text } = result.value;
    const trigger = normalizeMacroTrigger(rawTrigger);
    if (
      !id ||
      ids.has(id) ||
      trigger === ";" ||
      macros.has(trigger) ||
      !label.trim() ||
      !text.trim()
    )
      continue;
    macros.set(trigger, { id, trigger, label, text });
    ids.add(id);
  }
  return [...macros.values()];
});

function updatePreferences(patch: Partial<EditorPreferences>) {
  preferencesStore.write({ ...preferencesStore.getSnapshot(), ...patch });
}

type MacroInput = Omit<ClinicalMacro, "id" | "builtin"> & { id?: string };
const readImportedMacro = Schema.decodeUnknownOption(
  Schema.Struct({ trigger: Schema.String, label: Schema.String, text: Schema.String }),
);

function prepareMacro({ trigger: rawTrigger, label, text }: MacroInput) {
  const trigger = normalizeMacroTrigger(rawTrigger);
  if (trigger === ";" || !label.trim() || !text.trim()) return null;
  return { trigger, label: label.trim(), text };
}

function upsertMacro(input: MacroInput) {
  const prepared = prepareMacro(input);
  if (!prepared) throw new Error("Informe um atalho, um nome e um texto para a macro.");

  const macros = macrosStore.getSnapshot();
  const current = macros.find(({ id }) => id === input.id);
  if (
    current?.builtin ||
    macros.some(({ id, trigger }) => trigger === prepared.trigger && id !== current?.id)
  ) {
    throw new Error("Este atalho já está em uso.");
  }

  const macro = { ...prepared, id: current?.id ?? newId() };
  macrosStore.write(
    current ? macros.map((item) => (item.id === current.id ? macro : item)) : [...macros, macro],
  );
}

function removeMacro(id: string) {
  const macros = macrosStore.getSnapshot();
  macrosStore.write(macros.filter((macro) => macro.builtin || macro.id !== id));
}

function importMacrosJson(raw: string) {
  let items;
  try {
    items = Schema.decodeUnknownSync(macroListSchema)(JSON.parse(raw));
  } catch {
    throw new Error("O JSON deve conter uma lista de macros.");
  }

  const macros = new Map(macrosStore.getSnapshot().map((macro) => [macro.trigger, macro]));
  const imported = new Set<string>();
  for (const item of items) {
    const result = readImportedMacro(item);
    if (result._tag === "None") continue;
    const prepared = prepareMacro(result.value);
    if (!prepared) continue;
    const current = macros.get(prepared.trigger);
    if (current?.builtin) continue;
    macros.set(prepared.trigger, { ...prepared, id: current?.id ?? newId() });
    imported.add(prepared.trigger);
  }

  if (imported.size) macrosStore.write([...macros.values()]);
  return imported.size;
}

function exportMacrosJson() {
  return JSON.stringify(
    macrosStore.getSnapshot().filter(({ builtin }) => !builtin),
    null,
    2,
  );
}

export function useEditorPreferences() {
  const preferences = useSyncExternalStore(
    preferencesStore.subscribe,
    preferencesStore.getSnapshot,
    preferencesStore.getDefaults,
  );
  return { preferences, updatePreferences, resetPreferences: preferencesStore.reset };
}

export function useClinicalMacros() {
  const macros = useSyncExternalStore(
    macrosStore.subscribe,
    macrosStore.getSnapshot,
    macrosStore.getDefaults,
  );
  return {
    macros,
    upsertMacro,
    removeMacro,
    resetMacros: macrosStore.reset,
    importMacrosJson,
    exportMacrosJson,
  };
}
