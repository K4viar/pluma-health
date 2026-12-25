import { useClinicalMacros } from "../lib/use-clinical-macros";
import { useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { normalizeMacroTrigger } from "../lib/editor-preferences";
import type { ClinicalMacro } from "../lib/editor-preferences";
import { Button, Field, Input, Textarea } from "./ui/primitives";
import { useDialogFocus } from "./use-dialog-focus";

const emptyDraft = { trigger: "", label: "", text: "" };

export function ClinicalMacrosDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <MacrosDialogContent onClose={onClose} /> : null;
}

function MacrosDialogContent({ onClose }: { onClose: () => void }) {
  const { macros, upsertMacro, removeMacro, resetMacros, importMacrosJson, exportMacrosJson } =
    useClinicalMacros();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [draft, setDraft] = useState<Omit<ClinicalMacro, "id"> & { id?: string }>(emptyDraft);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  useDialogFocus(dialogRef, onClose, true, true);

  async function saveMacro(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await upsertMacro(draft);
    } catch (cause) {
      setStatus("");
      setError(macroError(cause, "Não foi possível salvar a macro."));
      return;
    }
    setError("");
    setDraft(emptyDraft);
    setStatus("Macro salva.");
  }

  function editMacro(macro: ClinicalMacro) {
    setDraft(macro);
    setStatus("");
    setError("");
    triggerRef.current?.focus();
  }

  async function deleteMacro(macro: ClinicalMacro) {
    try {
      await removeMacro(macro.id);
    } catch {
      setStatus("");
      setError("Não foi possível excluir a macro.");
      return;
    }
    if (draft.id === macro.id) setDraft(emptyDraft);
    setError("");
    setStatus(`Macro ${macro.trigger} excluída.`);
  }

  function downloadMacros() {
    const file = new Blob([exportMacrosJson()], { type: "application/json" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "pluma-health-macros.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importFile(file: File) {
    setError("");
    setStatus("");
    let count;
    try {
      count = await importMacrosJson(await file.text());
    } catch (cause) {
      setError(macroError(cause, "Não foi possível importar as macros."));
      return;
    }
    setDraft(emptyDraft);
    setStatus(
      count === 0
        ? "Nenhuma macro personalizada válida no arquivo."
        : count === 1
          ? "1 macro importada."
          : `${count} macros importadas.`,
    );
  }

  async function restoreDefaults() {
    try {
      await resetMacros();
    } catch {
      setStatus("");
      setError("Não foi possível restaurar as macros padrão.");
      return;
    }
    setDraft(emptyDraft);
    setConfirmReset(false);
    setError("");
    setStatus("Macros padrão restauradas.");
  }
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-modal="true"
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-auto overscroll-contain rounded-xl border border-clinical-border bg-clinical-surface p-4 text-clinical-text shadow-xl backdrop:bg-clinical-bg/75 md:p-5"
      tabIndex={-1}
    >
      <div className="mb-4 flex items-start justify-between gap-2">
        <div>
          <h2
            id={titleId}
            className="text-lg font-semibold"
            data-dialog-initial-focus
            tabIndex={-1}
          >
            Macros de texto
          </h2>
          <p className="mt-1 text-sm text-clinical-muted">
            Atalhos pessoais na biblioteca criptografada. Não inclua dados de pacientes.
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Fechar
        </Button>
      </div>

      <ul className="divide-y divide-clinical-border rounded-md border border-clinical-border">
        {macros.map((macro) => (
          <li key={macro.id} className="flex flex-wrap items-start justify-between gap-1 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
                <code className="text-xs wrap-anywhere text-clinical-primary">{macro.trigger}</code>
                {macro.label}
              </p>
              <p className="text-xs whitespace-pre-wrap wrap-anywhere text-clinical-muted">
                {macro.text}
              </p>
            </div>
            {macro.builtin ? null : (
              <div className="flex gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Editar ${macro.trigger}`}
                  onClick={() => editMacro(macro)}
                >
                  Editar
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-clinical-danger-ink!"
                  aria-label={`Excluir ${macro.trigger}`}
                  onClick={() => deleteMacro(macro)}
                >
                  Excluir
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <form className="mt-4 grid gap-2" onSubmit={saveMacro}>
        <h3 className="text-sm font-semibold">{draft.id ? "Editar macro" : "Nova macro"}</h3>
        <div className="grid gap-2 sm:grid-cols-[1fr_2fr]">
          <Field label="Atalho">
            <Input
              ref={triggerRef}
              placeholder=";neuro"
              value={draft.trigger}
              onChange={(event) => setDraft({ ...draft, trigger: event.target.value })}
              onBlur={() => {
                if (draft.trigger)
                  setDraft({ ...draft, trigger: normalizeMacroTrigger(draft.trigger) });
              }}
              autoComplete="off"
              required
            />
          </Field>
          <Field label="Nome">
            <Input
              value={draft.label}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
              required
            />
          </Field>
        </div>
        <Field label="Texto da macro">
          <Textarea
            value={draft.text}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            required
          />
        </Field>
        <div className="flex flex-wrap gap-1">
          <Button type="submit" size="sm">
            Salvar macro
          </Button>
          {draft.id ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(emptyDraft)}>
              Cancelar edição
            </Button>
          ) : null}
        </div>
      </form>

      <div className="mt-4 flex flex-wrap items-center gap-1 border-t border-clinical-border pt-3">
        <Button type="button" variant="ghost" size="sm" onClick={downloadMacros}>
          Exportar JSON
        </Button>
        <label className="inline-flex min-h-8 cursor-pointer items-center rounded-md px-2 text-xs font-medium hover:bg-clinical-surface-subtle focus-within:outline-2 focus-within:outline-clinical-primary md:min-h-7">
          Importar JSON
          <input
            type="file"
            className="sr-only"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void importFile(file);
            }}
          />
        </label>
        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmReset(true)}>
          Restaurar padrões
        </Button>
      </div>
      {confirmReset ? (
        <div className="mt-2 flex flex-wrap items-center gap-1 rounded-md bg-clinical-surface-subtle p-2 text-xs">
          <span className="mr-auto">
            Excluir as macros personalizadas e restaurar as quatro padrão?
          </span>
          <Button type="button" variant="danger" size="sm" onClick={restoreDefaults}>
            Restaurar
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmReset(false)}>
            Cancelar
          </Button>
        </div>
      ) : null}
      {status ? <output className="mt-2 block text-xs text-clinical-muted">{status}</output> : null}
      {error ? (
        <p className="mt-2 text-xs text-clinical-danger-ink" role="alert">
          {error}
        </p>
      ) : null}
    </dialog>
  );
}

function macroError(cause: unknown, fallback: string) {
  return cause instanceof Error ? cause.message : fallback;
}
