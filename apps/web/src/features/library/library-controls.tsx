import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { LibraryScope } from "@pluma/contracts/clinical/library";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { DiscardConfirmation } from "../../components/discard-confirmation";
import { discardDecision } from "../../components/modal-discard";
import { Button, Field, Select } from "../../components/ui/primitives";
import { ClickableItem } from "../../components/ui/clickable-item";
import { useAccessScope } from "../../lib/access-scope";
import { queryKeys } from "../../lib/api/query-keys";
import { getSession } from "../../lib/api/session";

export function useLibraryKey() {
  const { epoch } = useAccessScope();
  return ["private", epoch, "clinical-library"] as const;
}

export type LibrarySectionProps = {
  createOpen: boolean;
  closeCreate: () => void;
};

export function useLibraryAccess() {
  const { data } = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const user = data?.user;
  const canWrite = !!user && roleHasPermission(user.role, "clinical:write");
  return {
    canWrite,
    canManage: (item: { ownerUserId: string | null; scope: LibraryScope }) =>
      canWrite &&
      (item.ownerUserId === user?.id || (item.scope === "organization" && user?.role === "admin")),
  };
}

export function useLibraryWrite() {
  const client = useQueryClient();
  const libraryKey = useLibraryKey();
  return useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; complete?: () => void }) => run(),
    onSuccess: async (_, { complete }) => {
      complete?.();
      await client.invalidateQueries({ queryKey: libraryKey });
    },
  });
}

export function LibraryError({ error }: { error: unknown }) {
  return error ? (
    <p
      role="alert"
      className="rounded-lg border border-clinical-danger bg-clinical-danger-surface p-3 text-sm text-clinical-text"
    >
      {error instanceof Error ? error.message : "Não foi possível concluir a operação."}
    </p>
  ) : null;
}

export function LibraryCard({
  children,
  onOpen,
}: {
  children: ReactNode;
  /** Whole-card activation; secondary controls inside keep their own action. */
  onOpen?: (() => void) | undefined;
}) {
  return (
    <ClickableItem
      as="article"
      className={`grid content-start gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-4 ${onOpen ? "hover:border-clinical-border-strong" : ""}`}
      onActivate={onOpen}
    >
      {children}
    </ClickableItem>
  );
}

export function LibraryDialog({
  title,
  onClose,
  busy,
  dirty = false,
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  /** Unsaved changes: closing asks "Descartar alterações?" in this same modal. */
  dirty?: boolean;
  children: ReactNode | ((controls: { requestClose: () => void }) => ReactNode);
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  // If the work becomes clean (saved) while asking, drop the question.
  const showDiscardConfirmation = confirmingDiscard && dirty;
  const continueEditing = () => {
    setConfirmingDiscard(false);
    closeButtonRef.current?.focus();
  };
  const requestClose = () => {
    const decision = discardDecision({ dirty, busy });
    if (decision === "blocked") return;
    if (decision === "confirm-discard") setConfirmingDiscard(true);
    else onClose();
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl overflow-auto rounded-xl border border-clinical-border bg-clinical-surface p-4 text-clinical-text shadow-xl backdrop:bg-black/55 sm:p-6"
      onCancel={(event) => {
        event.preventDefault();
        // Esc first leaves the discard question, then closes the editor.
        if (showDiscardConfirmation) continueEditing();
        else requestClose();
      }}
    >
      <header className="mb-4 flex items-center justify-between gap-4">
        <h2 id={titleId} className="text-xl font-semibold">
          {title}
        </h2>
        <Button
          ref={closeButtonRef}
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={requestClose}
        >
          Fechar
        </Button>
      </header>
      {showDiscardConfirmation ? (
        <DiscardConfirmation onContinue={continueEditing} onDiscard={onClose} />
      ) : null}
      {/* Kept mounted (hidden) so returning to editing restores the form intact. */}
      <div hidden={showDiscardConfirmation}>
        {typeof children === "function" ? children({ requestClose }) : children}
      </div>
    </dialog>
  );
}

export function ScopeField({
  value,
  onChange,
}: {
  value: LibraryScope;
  onChange: (value: LibraryScope) => void;
}) {
  return (
    <Field label="Visibilidade">
      <Select
        value={value}
        onChange={({ target }) =>
          onChange(target.value === "organization" ? "organization" : "personal")
        }
      >
        <option value="personal">Pessoal</option>
        <option value="organization">Clínica</option>
      </Select>
    </Field>
  );
}

export function LibraryRemoveDialog({
  name,
  action,
  onClose,
  onConfirm,
}: {
  name: string;
  action: string;
  onClose: () => void;
  onConfirm: () => Promise<unknown>;
}) {
  const write = useLibraryWrite();
  return (
    <LibraryDialog title={action} onClose={onClose} busy={write.isPending}>
      <p className="mb-4 text-sm text-clinical-muted">Confirma a remoção de “{name}”?</p>
      <LibraryError error={write.error} />
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose} disabled={write.isPending}>
          Cancelar
        </Button>
        <Button
          type="button"
          variant="danger"
          disabled={write.isPending}
          onClick={() => write.mutate({ run: onConfirm, complete: onClose })}
        >
          {action}
        </Button>
      </div>
    </LibraryDialog>
  );
}
