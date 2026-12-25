import { useQuery, useQueryClient } from "@tanstack/react-query";
import { richTextToPlainText } from "@pluma/shared/rich-text";
import { useAccessScope, getAccessEpoch } from "./access-scope";
// Loading the HTTP adapter is deferred until there is an authorized browser request.
const libraryApi = () => import("./api/library");
import { Schema } from "effect";
import {
  DEFAULT_CLINICAL_MACROS,
  normalizeMacroTrigger,
  type ClinicalMacro,
} from "./editor-preferences";
const macroListSchema = Schema.Array(Schema.Unknown);
type MacroInput = Omit<ClinicalMacro, "id" | "builtin"> & { id?: string };
const readImportedMacro = Schema.decodeUnknownOption(
  Schema.Struct({ trigger: Schema.String, label: Schema.String, text: Schema.String }),
);

function prepareMacro({ trigger: rawTrigger, label, text }: MacroInput) {
  const trigger = normalizeMacroTrigger(rawTrigger);
  if (trigger === ";" || !label.trim() || !text.trim()) return null;
  return { trigger, label: label.trim(), text };
}

export function useClinicalMacros(enabled = true) {
  const client = useQueryClient();
  const { epoch } = useAccessScope();
  const access = getAccessEpoch();
  const libraryKey = ["private", epoch, "clinical-library"];
  const templates = useQuery({
    queryKey: [...libraryKey, "templates"],
    queryFn: async () => (await libraryApi()).listLibraryTemplates(),
    enabled: enabled && access !== null,
  });
  const personal = (enabled ? (templates.data ?? []) : []).flatMap((item) =>
    !!item.contentRevision &&
    item.scope === "personal" &&
    item.workflow?.kind === "phrase" &&
    item.workflow.target === "evolution"
      ? [
          {
            id: item.id,
            revision: item.contentRevision,
            label: item.title,
            trigger: item.workflow.shortcut,
            text: richTextToPlainText(item.contentJson),
          },
        ]
      : [],
  );
  const macros: readonly ClinicalMacro[] = enabled ? [...DEFAULT_CLINICAL_MACROS, ...personal] : [];
  const verify = () => {
    if (access === null || getAccessEpoch() !== access || !templates.isSuccess)
      throw new Error("A biblioteca mudou ou não está disponível. Reabra as macros.");
  };
  const refresh = () => client.invalidateQueries({ queryKey: libraryKey });
  async function upsertMacro(input: MacroInput) {
    verify();
    const entry = prepareMacro(input);
    if (!entry || !/^;[a-z0-9_-]{1,40}$/u.test(entry.trigger) || entry.text.length > 12000)
      throw new Error("Informe atalho válido, nome e texto de até 12 mil caracteres.");
    if (macros.some((m) => m.trigger === entry.trigger && m.id !== input.id))
      throw new Error("Atalho já existente.");
    if (input.id && !personal.some((m) => m.id === input.id)) throw new Error("A macro mudou.");
    const fields = {
      title: entry.label,
      workflow: { kind: "phrase" as const, target: "evolution" as const, shortcut: entry.trigger },
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: entry.text }] }],
      },
    };
    const previous = personal.find((m) => m.id === input.id);
    const api = await libraryApi();
    verify();
    if (input.id && previous)
      await api.updateLibraryTemplate(input.id, {
        ...fields,
        expectedContentRevision: previous.revision,
      });
    else
      await api.createLibraryTemplate({
        ...fields,
        category: "Frase",
        scope: "personal",
        specialty: "Geral",
        isDefault: false,
        isFavorite: false,
        description: "",
      });
    await refresh();
  }
  async function removeMacro(id: string) {
    verify();
    if (!personal.some((m) => m.id === id)) throw new Error("Macro indisponível.");
    const api = await libraryApi();
    verify();
    await api.trashLibraryTemplate(id);
    await refresh();
  }
  return {
    macros,
    // Personal macros live in the library; until it loads (or if it fails)
    // the list shows only defaults and must not read as complete.
    libraryPending: enabled && access !== null && templates.isPending,
    libraryError: enabled ? templates.error : null,
    verifyMacro: async (id: string, revision: string) => {
      verify();
      const api = await libraryApi();
      verify();
      const current = await api.getLibraryTemplate(id);
      verify();
      if (current.contentRevision !== revision)
        throw new Error("A frase mudou. Selecione o texto atualizado.");
    },
    upsertMacro,
    removeMacro,
    resetMacros: async () => {
      // eslint-disable-next-line no-await-in-loop -- Recheck the session between each encrypted write.
      for (const m of personal) await removeMacro(m.id);
    },
    exportMacrosJson: () => {
      verify();
      return JSON.stringify(personal, null, 2);
    },
    importMacrosJson: async (raw: string) => {
      verify();
      if (raw.length > 500000) throw new Error("Arquivo muito extenso.");
      const items = Schema.decodeUnknownSync(macroListSchema)(JSON.parse(raw));
      const seen = new Set(macros.map((m) => m.trigger));
      let count = 0;
      for (const item of items) {
        const result = readImportedMacro(item);
        if (result._tag === "None") continue;
        const clean = prepareMacro(result.value);
        if (!clean || seen.has(clean.trigger)) continue;
        // eslint-disable-next-line no-await-in-loop -- Serialize names and recheck access before each import.
        await upsertMacro(clean);
        seen.add(clean.trigger);
        count++;
      }
      return count;
    },
  };
}
