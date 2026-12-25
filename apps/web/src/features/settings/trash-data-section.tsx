import { invalidateWorkspaceKey } from "../../lib/invalidate-directory";
import type { TrashEntityType } from "@pluma/contracts/clinical/workspace-ops";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArchiveRestore } from "lucide-react";
import { useToast } from "@pluma/ui";
import { useState } from "react";
import { Button, EmptyState, Input, Panel, SectionHeader } from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { getSession, queryKeys } from "../../lib/api";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import { useDebouncedValue } from "../../lib/use-debounced-value";

const types = [
  ["patient", "Pacientes"],
  ["consultation", "Atendimentos"],
  ["encounterDocument", "Documentos"],
  ["documentTemplate", "Modelos"],
  ["savedPrompt", "Prompts"],
  ["assistantThread", "Chats"],
  ["appointment", "Agendamentos"],
  ["pendingItem", "Pendências"],
] as const satisfies readonly (readonly [TrashEntityType, string])[];

export function TrashDataSection() {
  const [search, setSearch] = useState("");
  const [type, setType] = useState<TrashEntityType>();
  const { toast } = useToast();
  const term = useDebouncedValue(search.trim(), 230);
  const client = useQueryClient();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const role = session.data?.user?.role ?? "viewer";
  const canWrite = roleHasPermission(role, "clinical:write");
  const canManage = roleHasPermission(role, "settings:manage");
  const trash = useQuery({
    queryKey: workspaceKey("trash", type ?? null, term),
    queryFn: () => workspaceApi.listTrash({ ...(type ? { entityType: type } : {}), search: term }),
    enabled: canWrite,
  });
  const restore = useMutation({
    mutationFn: ({
      entityType,
      entityId,
    }: {
      entityType: TrashEntityType;
      entityId: string;
      title: string;
    }) => workspaceApi.restore(entityType, entityId),
    onSuccess: async (_, item) => {
      toast({ title: `${item.title || "Registro"} restaurado.`, tone: "success" });
      await invalidateWorkspaceKey(client, workspaceKey().slice(0, 2));
    },
  });
  const pill =
    "min-h-10 rounded-full border border-clinical-border px-3 text-sm focus-visible:outline-2 focus-visible:outline-clinical-primary aria-pressed:bg-clinical-primary aria-pressed:text-clinical-primary-foreground";
  return (
    <Panel>
      <SectionHeader
        title="Lixeira da organização"
        action={
          canManage ? (
            <Link
              to="/settings"
              search={{ section: "data" }}
              className="text-sm text-clinical-primary underline"
            >
              Backup e dados
            </Link>
          ) : undefined
        }
      />
      {session.isSuccess && !canWrite ? (
        <EmptyState>Você não tem permissão para consultar a lixeira.</EmptyState>
      ) : (
        <>
          {(trash.data?.items.length ?? 0) > 8 || search || type ? (
            <>
              <Input
                aria-label="Buscar na lixeira"
                placeholder="Buscar na lixeira..."
                maxLength={120}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="my-4 flex flex-wrap gap-2" aria-label="Tipos de registro">
                <button
                  className={pill}
                  aria-pressed={!type}
                  type="button"
                  onClick={() => setType(undefined)}
                >
                  Todos
                </button>
                {types.map(([key, label]) => (
                  <button
                    className={pill}
                    key={key}
                    aria-pressed={type === key}
                    type="button"
                    onClick={() => setType(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </>
          ) : null}
          <ErrorNotice
            error={trash.error ?? session.error}
            message="Não foi possível carregar a lixeira."
            onRetry={() => void trash.refetch()}
            className="mb-3"
          />
          <ErrorNotice
            error={restore.error}
            message="Não foi possível restaurar o registro. Ele continua na lixeira."
            className="mb-3"
          />
          {!trash.error &&
            !trash.data?.items.length &&
            (trash.isPending ? (
              <RowsSkeleton label="Carregando itens da lixeira" rows={4} />
            ) : (
              <EmptyState>Nenhum item encontrado na lixeira.</EmptyState>
            ))}
          <ul className="grid gap-2">
            {trash.data?.items.map((item) => (
              <li
                key={`${item.entityType}:${item.entityId}`}
                className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-clinical-border bg-clinical-surface p-4"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-clinical-muted">
                    {types.find(([key]) => key === item.entityType)?.[1]}
                  </p>
                  <h3 className="mt-1 break-words font-semibold">
                    {item.title || "Registro sem título"}
                  </h3>
                  {item.subtitle && (
                    <p className="break-words text-sm text-clinical-muted">{item.subtitle}</p>
                  )}
                  <p className="mt-1 text-sm text-clinical-muted">
                    Removido por {item.deletedByName} em{" "}
                    {new Date(item.deletedAt).toLocaleString("pt-BR")}
                  </p>
                  <p className="break-words text-sm text-clinical-muted">Motivo: {item.reason}</p>
                </div>
                <Button
                  variant="secondary"
                  disabled={restore.isPending}
                  onClick={() => {
                    restore.mutate(item);
                  }}
                >
                  <ArchiveRestore size={16} />
                  Restaurar
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}
