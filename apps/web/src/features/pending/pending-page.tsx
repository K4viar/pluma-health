import { roleHasPermission } from "@medsuite/contracts/permissions";
import type { PendingItem } from "@medsuite/contracts/clinical/workspace-ops";
import { Dialog, useToast } from "@medsuite/ui";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ListTodo, Plus, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { ListSkeleton } from "../../components/page-skeleton";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { getSession, queryKeys } from "../../lib/api";
import {
  type PendingScope,
  workspaceApi,
  workspaceKey,
  workspaceRefresh,
} from "../../lib/api/workspace-ops";
import { useDebouncedValue } from "../../lib/use-debounced-value";

const scopes = [
  ["mine", "Minhas"],
  ["area", "Da minha área"],
  ["all", "Todas"],
] as const;
const areas = {
  clinical: "Clínico",
  schedule: "Agenda",
  documentation: "Documentação",
  administrative: "Administração",
};
const priorities = { low: "Baixa", medium: "Média", high: "Alta" };
const priorityTone = { low: "slate", medium: "amber", high: "red" } as const;

export function PendingPage() {
  const { toast } = useToast();
  const [scope, setScope] = useState<PendingScope>("mine");
  const [status, setStatus] = useState<PendingItem["status"]>("open");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const term = useDebouncedValue(search.trim(), 250);
  const client = useQueryClient();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canWrite = roleHasPermission(session.data?.user?.role ?? "viewer", "clinical:write");
  const mine = useQuery({
    queryKey: workspaceKey("pending", "mine", "open"),
    queryFn: () => workspaceApi.listPending({ scope: "mine", status: "open" }),
    refetchInterval: workspaceRefresh,
  });
  const area = useQuery({
    queryKey: workspaceKey("pending", "area", "open"),
    queryFn: () => workspaceApi.listPending({ scope: "area", status: "open" }),
    refetchInterval: workspaceRefresh,
  });
  const all = useQuery({
    queryKey: workspaceKey("pending", "all", "open"),
    queryFn: () => workspaceApi.listPending({ scope: "all", status: "open" }),
    refetchInterval: workspaceRefresh,
  });
  const filtered = useQuery({
    queryKey: workspaceKey("pending", scope, status, term),
    queryFn: () => workspaceApi.listPending({ scope, status, search: term }),
    enabled: status === "done" || Boolean(term),
    refetchInterval: workspaceRefresh,
  });
  const tabQueries = { mine, area, all };
  const list = status === "done" || term ? filtered : tabQueries[scope];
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
      toast({
        title:
          action === "trash"
            ? "Pendência enviada à lixeira."
            : item.status === "open"
              ? "Pendência concluída."
              : "Pendência reaberta.",
        tone: "success",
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
        <div className="flex items-center gap-3">
          <span className="grid size-12 place-items-center rounded-2xl bg-clinical-accent-surface text-clinical-primary">
            <ListTodo size={21} />
          </span>
          <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
            Pendências
          </h1>
        </div>
        {canWrite && (
          <Button onClick={() => setCreating(true)}>
            <Plus size={17} />
            Nova pendência
          </Button>
        )}
      </header>
      <section className="grid gap-4 rounded-2xl border border-clinical-border bg-clinical-surface p-4">
        <div className="flex flex-wrap gap-2" aria-label="Escopo das pendências">
          {scopes.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={scope === value}
              onClick={() => setScope(value)}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-clinical-border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary aria-pressed:bg-clinical-primary aria-pressed:text-clinical-primary-foreground"
            >
              {label}
              <span className="rounded-full bg-clinical-bg/20 px-1.5 py-0.5 text-xs tabular-nums">
                {tabQueries[value].data?.items.length ?? "–"}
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
      {update.error && (
        <p role="alert" className="text-sm">
          {update.error.message}
        </p>
      )}
      {list.error && (
        <div role="alert" className="text-sm">
          {list.error.message}{" "}
          <Button variant="ghost" onClick={() => list.refetch()}>
            Tentar novamente
          </Button>
        </div>
      )}
      {list.isPending ? (
        <ListSkeleton rows={5} />
      ) : !list.error && !list.data?.items.length ? (
        <EmptyState>Nenhuma pendência encontrada.</EmptyState>
      ) : null}
      <ul className="grid gap-2">
        {list.data?.items.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-4"
          >
            <div className="min-w-0 flex-1">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <Badge tone={priorityTone[item.priority]}>{priorities[item.priority]}</Badge>
                <span className="text-xs text-clinical-muted">{areas[item.area]}</span>
              </div>
              <h2 className="break-words font-semibold">{item.title}</h2>
              {item.description && (
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-clinical-muted">
                  {item.description}
                </p>
              )}
              {item.dueAt && (
                <p className="mt-1 text-sm text-clinical-muted">
                  Prazo: {new Date(item.dueAt).toLocaleString("pt-BR")}
                </p>
              )}
              {item.patientId && (
                <Link
                  className="mt-1 inline-block text-sm text-clinical-primary underline"
                  to="/patients/$patientId"
                  params={{ patientId: item.patientId }}
                >
                  Abrir prontuário
                </Link>
              )}
            </div>
            {canWrite && (
              <div className="flex flex-wrap gap-1">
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
                <Button
                  variant="ghost"
                  aria-label={`Enviar ${item.title} para a lixeira`}
                  title="Enviar para a lixeira"
                  disabled={update.isPending}
                  onClick={() => update.mutate({ item, action: "trash" })}
                >
                  <Trash2 size={16} />
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {canWrite && creating && <NewPending onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewPending({ onClose }: { onClose: () => void }) {
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [area, setArea] = useState<PendingItem["area"]>("clinical");
  const [priority, setPriority] = useState<PendingItem["priority"]>("medium");
  const [dueAt, setDueAt] = useState("");
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      workspaceApi.createPending({
        title: title.trim(),
        description: description.trim(),
        area,
        priority,
        dueAt: dueAt ? new Date(dueAt).toISOString() : null,
      }),
    onSuccess: () => {
      toast({ title: "Pendência criada.", tone: "success" });
      void client.invalidateQueries({ queryKey: workspaceKey("pending") });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title="Nova pendência"
      onClose={() => {
        if (!save.isPending) onClose();
      }}
    >
      <form
        className="grid gap-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim()) save.mutate();
        }}
      >
        <Field label="Título">
          <Input
            required
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="Motivo">
          <Textarea
            value={description}
            maxLength={2000}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Área">
            <Select
              value={area}
              onChange={(event) => {
                const value = event.target.value;
                if (
                  value === "clinical" ||
                  value === "schedule" ||
                  value === "documentation" ||
                  value === "administrative"
                )
                  setArea(value);
              }}
            >
              {Object.entries(areas).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Prioridade">
            <Select
              value={priority}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "low" || value === "medium" || value === "high") setPriority(value);
              }}
            >
              {Object.entries(priorities).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Prazo">
          <Input
            type="datetime-local"
            value={dueAt}
            onChange={(event) => setDueAt(event.target.value)}
          />
        </Field>
        {save.error && <p role="alert">{save.error.message}</p>}
        <Button type="submit" disabled={!title.trim() || save.isPending}>
          Criar pendência
        </Button>
      </form>
    </Dialog>
  );
}
