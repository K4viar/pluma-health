import { roleHasPermission } from "@pluma/contracts/permissions";
import type { PendingItem } from "@pluma/contracts/clinical/workspace-ops";
import { DropdownMenu, DropdownMenuItem, RollingNumber, useToast } from "@pluma/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Ellipsis, Plus, Undo2 } from "lucide-react";
import { useState } from "react";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { Badge, Button, EmptyState, Input, Select } from "../../components/ui/primitives";
import { ClickableItem } from "../../components/ui/clickable-item";
import { getPatient, getSession, queryKeys } from "../../lib/api";
import {
  type PendingScope,
  workspaceApi,
  workspaceKey,
  workspaceRefresh,
} from "../../lib/api/workspace-ops";
import { useDebouncedValue } from "../../lib/use-debounced-value";

import { areas, priorities, NewPending } from "./new-pending";
import { sortPendingItems } from "./pending-order";
import { ReturnRequestsPanel } from "../returns/return-requests-panel";

const scopes = [
  ["mine", "Minhas"],
  ["area", "Da minha área"],
  ["all", "Todas"],
] as const;
function overdueLabel(item: PendingItem): string | null {
  if (item.status !== "open" || !item.dueAt) return null;
  const elapsed = Date.now() - new Date(item.dueAt).getTime();
  if (!(elapsed > 0)) return null;
  const hours = Math.floor(elapsed / 3_600_000);
  if (hours < 1) return "Vencida há menos de 1 hora";
  if (hours < 24) return `Vencida há ${hours} ${hours === 1 ? "hora" : "horas"}`;
  const days = Math.floor(hours / 24);
  return `Vencida há ${days} ${days === 1 ? "dia" : "dias"}`;
}

export function PendingPage({
  patientId,
  initialTab,
}: {
  patientId?: string | undefined;
  initialTab?: "pending" | "returns" | undefined;
} = {}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [section, setSection] = useState<"pending" | "returns">(initialTab ?? "pending");
  const [scope, setScope] = useState<PendingScope>(patientId ? "all" : "mine");
  const [status, setStatus] = useState<PendingItem["status"]>("open");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const term = useDebouncedValue(search.trim(), 250);
  const client = useQueryClient();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canWrite = roleHasPermission(session.data?.user?.role ?? "viewer", "clinical:write");
  const patient = useQuery({
    queryKey: queryKeys.patient(patientId ?? ""),
    queryFn: () => getPatient(patientId ?? ""),
    enabled: Boolean(patientId),
  });
  const patientFilter = patientId ? { patientId } : {};
  // Counts for every scope load once (and on invalidation/focus), but only
  // the visible list polls: three overlapping scope polls plus the filtered
  // query re-downloaded the same items every refresh cycle.
  const isPendingTab = section === "pending";
  const polling = isPendingTab && status === "open" && !term;
  const mine = useQuery({
    queryKey: workspaceKey("pending", "mine", "open", patientId ?? null),
    queryFn: ({ signal }) =>
      workspaceApi.listPending({ scope: "mine", status: "open", ...patientFilter }, signal),
    enabled: isPendingTab,
    refetchInterval: polling && scope === "mine" ? workspaceRefresh : false,
  });
  const area = useQuery({
    queryKey: workspaceKey("pending", "area", "open", patientId ?? null),
    queryFn: ({ signal }) =>
      workspaceApi.listPending({ scope: "area", status: "open", ...patientFilter }, signal),
    enabled: isPendingTab,
    refetchInterval: polling && scope === "area" ? workspaceRefresh : false,
  });
  const all = useQuery({
    queryKey: workspaceKey("pending", "all", "open", patientId ?? null),
    queryFn: ({ signal }) =>
      workspaceApi.listPending({ scope: "all", status: "open", ...patientFilter }, signal),
    enabled: isPendingTab,
    refetchInterval: polling && scope === "all" ? workspaceRefresh : false,
  });
  const filtered = useQuery({
    queryKey: workspaceKey("pending", scope, status, term, patientId ?? null),
    queryFn: ({ signal }) =>
      workspaceApi.listPending({ scope, status, search: term, ...patientFilter }, signal),
    enabled: isPendingTab && (status === "done" || Boolean(term)),
    refetchInterval: isPendingTab ? workspaceRefresh : false,
    // Keep previous cards while searching/filtering; never across epoch,
    // scope, status or patient (key: private, epoch, workspace, pending,
    // scope, status, term, patientId).
    placeholderData: (previous, previousQuery) => {
      const k = previousQuery?.queryKey;
      return k &&
        k[1] === workspaceKey()[1] &&
        k[4] === scope &&
        k[5] === status &&
        k[7] === (patientId ?? null)
        ? previous
        : undefined;
    },
  });
  const tabQueries = { mine, area, all };
  const list = status === "done" || term ? filtered : tabQueries[scope];
  // Urgency order (overdue/priority first), not creation order: the API
  // returns insertion order, which buried the overdue high-priority item.
  const sortedItems = sortPendingItems(list.data?.items ?? []);
  const restore = useMutation({
    mutationFn: (item: PendingItem) => workspaceApi.restore("pendingItem", item.id),
    onSuccess: () => {
      toast({ title: "Pendência restaurada.", tone: "success" });
      return Promise.all([
        client.invalidateQueries({ queryKey: workspaceKey("pending") }),
        client.invalidateQueries({ queryKey: workspaceKey("trash") }),
      ]);
    },
    onError: (error) =>
      toast({
        title: "Não foi possível restaurar a pendência.",
        description: error.message,
        tone: "danger",
      }),
  });
  const update = useMutation({
    mutationFn: async ({ item, action }: { item: PendingItem; action: "toggle" | "trash" }) => {
      if (action === "trash")
        await workspaceApi.trashPending(item.id, "Pendência enviada à lixeira");
      else
        await workspaceApi.updatePending(item.id, {
          status: item.status === "open" ? "done" : "open",
        });
    },
    onSuccess: (_, { item, action }) => {
      // Trashing and toggling are reversible: execute directly and offer
      // Desfazer in the toast instead of a confirmation modal or a filter
      // change to find the item again.
      toast({
        title:
          action === "trash"
            ? "Pendência enviada à lixeira."
            : item.status === "open"
              ? "Pendência concluída."
              : "Pendência reaberta.",
        tone: "success",
        action: {
          label: "Desfazer",
          onClick: () =>
            action === "trash"
              ? restore.mutate(item)
              : update.mutate({
                  item: { ...item, status: item.status === "open" ? "done" : "open" },
                  action: "toggle",
                }),
        },
      });
      return Promise.all([
        client.invalidateQueries({ queryKey: workspaceKey("pending") }),
        client.invalidateQueries({ queryKey: workspaceKey("trash") }),
      ]);
    },
  });
  return (
    <div className="grid gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
            {section === "returns" ? "Retornos solicitados" : "Pendências"}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-lg border border-clinical-border p-0.5"
            aria-label="Tipo de fila"
          >
            <button
              type="button"
              aria-pressed={section === "pending"}
              onClick={() => setSection("pending")}
              className="min-h-9 rounded-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary aria-pressed:bg-clinical-primary aria-pressed:text-clinical-primary-foreground"
            >
              Pendências
            </button>
            <button
              type="button"
              aria-pressed={section === "returns"}
              onClick={() => setSection("returns")}
              className="min-h-9 rounded-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary aria-pressed:bg-clinical-primary aria-pressed:text-clinical-primary-foreground"
            >
              Retornos solicitados
            </button>
          </div>
          {section === "pending" && canWrite && (!patientId || patient.isSuccess) && (
            <Button onClick={() => setCreating(true)}>
              <Plus size={17} />
              Nova pendência
            </Button>
          )}
        </div>
      </header>
      {patientId ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          {patient.isSuccess ? (
            <Link
              to="/patients/$patientId"
              params={{ patientId }}
              className="text-clinical-primary underline"
            >
              {patient.data.patient.fullName}
            </Link>
          ) : (
            <span>{patient.isError ? "Paciente indisponível" : "Carregando paciente…"}</span>
          )}
          <Link to="/pending" search={{}} className="text-clinical-primary underline">
            Ver todos os pacientes
          </Link>
        </div>
      ) : null}
      {section === "returns" ? (
        <ReturnRequestsPanel
          patientId={patientId}
          patientName={patient.data?.patient.fullName}
          canWrite={canWrite}
        />
      ) : (
        <>
          <section className="grid gap-4 rounded-2xl border border-clinical-border bg-clinical-surface p-4">
            <div className="flex flex-wrap gap-2" aria-label="Escopo das pendências">
              {scopes.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={scope === value}
                  onClick={() => {
                    setScope(value);
                    void client.invalidateQueries({
                      queryKey: workspaceKey("pending", value, "open", patientId ?? null),
                    });
                  }}
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-clinical-border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary aria-pressed:bg-clinical-primary aria-pressed:text-clinical-primary-foreground"
                >
                  {label}
                  <span className="rounded-full bg-clinical-bg/20 px-1.5 py-0.5 text-xs tabular-nums">
                    {tabQueries[value].data ? (
                      <>
                        <RollingNumber value={tabQueries[value].data.items.length} /> em aberto
                      </>
                    ) : (
                      "– em aberto"
                    )}
                  </span>
                </button>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_11rem]">
              <Input
                aria-label="Buscar por tipo, paciente ou motivo"
                placeholder="Buscar por tipo, paciente ou motivo"
                value={search}
                maxLength={120}
                onChange={(event) => setSearch(event.target.value)}
              />
              <Select
                aria-label="Situação da pendência"
                value={status}
                onChange={(event) => setStatus(event.target.value === "done" ? "done" : "open")}
              >
                <option value="open">Em aberto</option>
                <option value="done">Concluídas</option>
              </Select>
            </div>
          </section>
          <ErrorNotice
            error={update.error}
            message="Não foi possível atualizar a pendência. Ela continua como estava; tente novamente."
          />
          <ErrorNotice
            error={list.error}
            message="Não foi possível carregar as pendências."
            onRetry={() => void list.refetch()}
          />
          <div className="flex min-h-5 items-center justify-end">
            {list.isFetching && list.data ? (
              <output className="text-xs text-clinical-muted">Atualizando pendências…</output>
            ) : null}
          </div>
          {list.isPending && !list.data ? (
            <RowsSkeleton label="Carregando pendências" rows={5} rowClassName="min-h-28" />
          ) : !list.error && !list.data?.items.length ? (
            <EmptyState>Nenhuma pendência encontrada.</EmptyState>
          ) : null}
          <ul className="grid gap-2">
            {sortedItems.map((item) => {
              const itemPatientId = item.patientId;
              return (
                <ClickableItem
                  as="li"
                  key={item.id}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-4"
                  onActivate={
                    itemPatientId
                      ? () =>
                          void navigate({
                            to: "/patients/$patientId",
                            params: { patientId: itemPatientId },
                          })
                      : undefined
                  }
                >
                  <div className="min-w-0 flex-1">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      {item.priority === "high" ? (
                        <Badge tone="red">Prioridade alta</Badge>
                      ) : (
                        <span className="text-xs text-clinical-muted">
                          Prioridade {priorities[item.priority].toLocaleLowerCase("pt-BR")}
                        </span>
                      )}
                      {overdueLabel(item) ? <Badge tone="red">{overdueLabel(item)}</Badge> : null}
                      <span className="text-xs text-clinical-muted">{areas[item.area]}</span>
                    </div>
                    <h2 className="break-words font-semibold">{item.title}</h2>
                    {item.description && (
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-clinical-muted">
                        {item.description}
                      </p>
                    )}
                    {item.dueAt && (
                      <p
                        className={`mt-1 text-sm ${overdueLabel(item) ? "font-medium text-clinical-danger-ink" : "text-clinical-muted"}`}
                      >
                        Prazo:{" "}
                        {new Date(item.dueAt).toLocaleString("pt-BR", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </p>
                    )}
                    {item.origin && (
                      <p className="mt-1 text-sm text-clinical-muted">
                        Exame solicitado — acompanhamento no prontuário, em Exames.
                      </p>
                    )}
                    {item.patientId && (
                      <Link
                        className="mt-1 inline-flex min-h-10 items-center text-sm text-clinical-primary underline"
                        to="/patients/$patientId"
                        params={{ patientId: item.patientId }}
                      >
                        Abrir prontuário
                      </Link>
                    )}
                  </div>
                  {canWrite && !item.origin && (
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        variant="secondary"
                        disabled={update.isPending}
                        onClick={() => update.mutate({ item, action: "toggle" })}
                      >
                        {item.status === "done" ? (
                          <>
                            <Undo2 size={16} />
                            Reabrir
                          </>
                        ) : (
                          <>
                            <Check size={16} />
                            Concluir
                          </>
                        )}
                      </Button>
                      {/* Rare/destructive action in the overflow menu (D-23):
                      Concluir stays inline and delimited; trashing needs
                      two deliberate steps and keeps its Desfazer toast. */}
                      <DropdownMenu
                        label={`Mais ações da pendência ${item.title}`}
                        align="end"
                        trigger={<Ellipsis size={19} aria-hidden="true" />}
                        triggerClassName="grid size-10 place-items-center border border-clinical-border-strong bg-clinical-surface hover:bg-clinical-surface-subtle lg:size-8"
                      >
                        <DropdownMenuItem
                          disabled={update.isPending}
                          onClick={() => update.mutate({ item, action: "trash" })}
                        >
                          Enviar para a lixeira
                        </DropdownMenuItem>
                      </DropdownMenu>
                    </div>
                  )}
                </ClickableItem>
              );
            })}
          </ul>
          {canWrite && creating && (!patientId || patient.isSuccess) && (
            <NewPending
              patient={patientId ? patient.data?.patient : undefined}
              onClose={() => setCreating(false)}
            />
          )}
        </>
      )}
    </div>
  );
}
