import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { LibraryScope } from "@pluma/contracts/clinical/library";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { useToast } from "@pluma/ui";
import { Button, Field, Select } from "../../components/ui/primitives";
import { ErrorNotice } from "../ui-feedback";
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
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({
      run,
    }: {
      run: () => Promise<unknown>;
      complete?: () => void;
      success?: string;
    }) => run(),
    onSuccess: async (_, { complete, success }) => {
      complete?.();
      // Every library write confirms visibly (save, favorite, default,
      // scope, activate, restore, trash) instead of silently closing.
      toast({ title: success ?? "Alteração salva na biblioteca.", tone: "success" });
      await client.invalidateQueries({ queryKey: libraryKey });
    },
  });
}

export function LibraryError({
  error,
  message = "Não foi possível concluir a operação. Confira a conexão e tente novamente.",
  onRetry,
}: {
  error: unknown;
  message?: string;
  onRetry?: (() => void) | undefined;
}) {
  return <ErrorNotice error={error} message={message} onRetry={onRetry} />;
}

export function LibraryCard({ children }: { children: ReactNode }) {
  return (
    <article className="grid content-start gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-4">
      {children}
    </article>
  );
}

export function LibraryDialog({
  title,
  onClose,
  busy,
  children,
}: {
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl overflow-auto rounded-xl border border-clinical-border bg-clinical-surface p-4 text-clinical-text shadow-xl backdrop:bg-black/55 sm:p-6"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <header className="mb-4 flex items-center justify-between gap-4">
        <h2 id={titleId} className="text-xl font-semibold">
          {title}
        </h2>
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
          Fechar
        </Button>
      </header>
      {children}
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
