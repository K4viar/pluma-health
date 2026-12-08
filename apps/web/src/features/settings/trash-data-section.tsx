import type { TrashEntityType } from "@medsuite/contracts/clinical/workspace-ops";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestore, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  Badge,
  Button,
  EmptyState,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
} from "../../components/ui/primitives";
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

export function TrashDataSection({ view }: { view?: "overview" | "trash" } = {}) {
  const showTrash = view
    ? view === "trash"
    : window.location.pathname === "/settings/trash" ||
      new URLSearchParams(window.location.search).get("section") === "trash";
  return showTrash ? (
    <TrashList />
  ) : (
    <Panel>
      <SectionHeader title="Gestão de dados" />
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-clinical-border p-4">
        <div className="flex items-start gap-3">
          <Trash2 size={20} className="mt-1 text-clinical-muted" />
          <div>
            <h3 className="font-semibold">Lixeira da organização</h3>
            <p className="mt-1 text-sm text-clinical-muted">
              Consulte itens removidos e restaure registros com histórico de auditoria.
            </p>
          </div>
        </div>
        <a
          className="rounded-md px-3 py-2 text-sm font-semibold text-clinical-primary underline focus-visible:outline-2"
          href="/settings/trash"
        >
          Abrir lixeira
        </a>
      </div>
    </Panel>
  );
}

function TrashList() {
  const [search, setSearch] = useState("");
  const [type, setType] = useState<TrashEntityType>();
  const [feedback, setFeedback] = useState("");
  const term = useDebouncedValue(search.trim(), 230);
  const client = useQueryClient();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canWrite = roleHasPermission(session.data?.user?.role ?? "viewer", "clinical:write");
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
      setFeedback(`${item.title || "Registro"} restaurado.`);
      await client.invalidateQueries({ queryKey: workspaceKey().slice(0, 2) });
    },
  });
  const pill =
    "min-h-10 rounded-full border border-clinical-border px-3 text-sm focus-visible:outline-2 focus-visible:outline-clinical-primary aria-pressed:bg-clinical-primary aria-pressed:text-clinical-primary-foreground";
  return (
    <Panel>
      <SectionHeader
        title="Lixeira da organização"
        action={
          <a href="/settings?section=data" className="text-sm text-clinical-primary underline">
            Gestão de dados
          </a>
        }
      />
      {session.isSuccess && !canWrite ? (
        <EmptyState>Você não tem permissão para consultar a lixeira.</EmptyState>
      ) : (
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
          {feedback && (
            <output className="block mb-3 rounded-lg bg-clinical-success-surface p-3 text-sm">
              {feedback}
            </output>
          )}
          {(restore.error || trash.error || session.error) && (
            <p role="alert" className="mb-3 text-sm">
              {restore.error?.message ?? trash.error?.message ?? session.error?.message}
            </p>
          )}
          {!trash.error &&
            !trash.data?.items.length &&
            (trash.isPending ? (
              <LoadingNotice kind="load">Carregando itens da lixeira...</LoadingNotice>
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
                  <Badge>{types.find(([key]) => key === item.entityType)?.[1]}</Badge>
                  <h3 className="mt-2 break-words font-semibold">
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
                    setFeedback("");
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
