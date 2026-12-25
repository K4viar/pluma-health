import { clinicalVisitTypes, type ClinicalVisitType } from "@pluma/contracts/clinical/library";
import { richTextToPlainText } from "@pluma/shared/rich-text";
import { listLibraryTemplates } from "../../lib/api/library";
import type {
  EncounterModality,
  GlobalEncounterListQuery,
} from "@pluma/contracts/clinical/encounter-documents";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { CollapseItem, DropdownMenu, DropdownMenuItem, Skeleton, useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  LoadingNotice,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { ClickableItem } from "../../components/ui/clickable-item";
import { ListSkeleton, UpdatingNotice } from "../../components/page-skeleton";
import { useAccessScope } from "../../lib/access-scope";
import {
  getSession,
  listPatients,
  queryKeys,
  startConsultation,
  updateConsultation,
} from "../../lib/api";
import {
  listGlobalEncounters,
  restoreConsultation,
  trashConsultation,
  type GlobalEncounter,
} from "../../lib/api/encounter-documents";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { formatDate } from "../patient-detail/helpers";

const monthFormatter = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" });
const dialogClass =
  "m-auto w-[min(94vw,36rem)] max-h-[90dvh] overflow-auto rounded-xl border border-clinical-border bg-clinical-surface p-5 text-clinical-text shadow-xl backdrop:bg-black/55";

export function EncountersPage() {
  const access = useAccessScope();
  if (access.blocked) return null;
  return <EncountersList key={access.epoch} />;
}

function EncountersList() {
  const location = useLocation({ select: (current) => current.searchStr });
  const navigate = useNavigate();
  const queries = useQueryClient();
  const { toast } = useToast();
  const baseKey = queryKeys.globalEncounters;
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const monthLabel = monthFormatter.format(month);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<GlobalEncounterListQuery["status"]>();
  const [sort, setSort] = useState<NonNullable<GlobalEncounterListQuery["sort"]>>("recent");
  const [trashed, setTrashed] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const createRequested = new URLSearchParams(location).get("new") === "1";
  const closeCreate = () => {
    setCreating(false);
    if (createRequested) void navigate({ to: "/encounters", search: {}, replace: true });
  };
  const [renaming, setRenaming] = useState<GlobalEncounter | null>(null);
  // Single-row trash collapses first (details #20); bulk trash is the mass
  // exception and updates at once. Undo already rides the toast.
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const focusAfterCollapse = useRef<string | null>(null);
  const [rename, setRename] = useState("");
  const [batchFailure, setBatchFailure] = useState<string | null>(null);
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canWrite = roleHasPermission(session.data?.user?.role ?? "viewer", "clinical:write");
  const debouncedSearch = useDebouncedValue(search, 200);
  const searching = debouncedSearch.trim().length > 0;
  const query = {
    search: debouncedSearch || undefined,
    // Search spans every month; the month filter only applies to browsing.
    month:
      trashed || searching
        ? undefined
        : `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`,
    sort,
    status: trashed ? undefined : status,
  };
  const encounters = useQuery({
    queryKey: [...baseKey, query, trashed],
    queryFn: () => listGlobalEncounters(query, trashed),
    // Switching month/search/filter keeps the previous list (labelled as
    // updating) instead of blanking back to a skeleton; never across an
    // access-scope (epoch) or active/trash view change.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === queryKeys.globalEncounters[1] &&
      previousQuery.queryKey[4] === trashed
        ? previous
        : undefined,
  });
  const refresh = async (items: readonly { patientId: string }[]) => {
    await Promise.all([
      queries.invalidateQueries({ queryKey: baseKey }),
      queries.invalidateQueries({ queryKey: queryKeys.dashboard }),
      ...[...new Set(items.map(({ patientId }) => patientId))].map((id) =>
        queries.invalidateQueries({ queryKey: queryKeys.consultations(id) }),
      ),
    ]);
  };
  const change = useMutation({
    onMutate: () => {
      setBatchFailure(null);
    },
    mutationFn: async (
      action:
        | { type: "rename"; row: GlobalEncounter; title: string }
        | { type: "restore"; row: GlobalEncounter }
        | { type: "restoreMany"; rows: readonly GlobalEncounter[] }
        | { type: "trash"; rows: readonly GlobalEncounter[] },
    ) => {
      if (action.type === "rename") {
        await updateConsultation(action.row.id, {
          title: action.title,
          expectedUpdatedAt: action.row.updatedAt,
        });
        return {
          succeeded: [action.row],
          failed: [] as { row: GlobalEncounter; message: string }[],
        };
      }
      if (action.type === "restore") {
        await restoreConsultation(action.row.id);
        return {
          succeeded: [action.row],
          failed: [] as { row: GlobalEncounter; message: string }[],
        };
      }
      const runItem =
        action.type === "restoreMany"
          ? (row: GlobalEncounter) => restoreConsultation(row.id)
          : (row: GlobalEncounter) => trashConsultation(row.id);
      const results = await Promise.allSettled(action.rows.map((row) => runItem(row)));
      const succeeded: GlobalEncounter[] = [];
      const failed: { row: GlobalEncounter; message: string }[] = [];
      results.forEach((result, index) => {
        const row = action.rows[index];
        if (!row) return;
        if (result.status === "fulfilled") succeeded.push(row);
        else
          failed.push({
            row,
            message:
              result.reason instanceof Error
                ? result.reason.message
                : "Não foi possível concluir a operação.",
          });
      });
      if (succeeded.length === 0 && failed.length > 0) {
        throw new Error(failed[0]?.message ?? "Não foi possível concluir a operação.");
      }
      return { succeeded, failed };
    },
    onSuccess: (outcome, action) => {
      setRenaming(null);
      if (action.type === "trash") {
        const movedIds = new Set(outcome.succeeded.map(({ id }) => id));
        setSelected((previous) => new Set([...previous].filter((id) => !movedIds.has(id))));
        if (outcome.succeeded.length > 0) {
          // Trashing is reversible (Restaurar exists), so it runs directly and
          // offers Desfazer only for the rows that were actually moved.
          const movedRows = outcome.succeeded;
          toast({
            title:
              movedRows.length === 1
                ? "Atendimento enviado para a lixeira"
                : `${movedRows.length} atendimentos enviados para a lixeira`,
            tone: "success",
            action: {
              label: "Desfazer",
              onClick: () => change.mutate({ type: "restoreMany", rows: movedRows }),
            },
          });
        }
        if (outcome.failed.length > 0) {
          const detail = outcome.failed[0]?.message ?? "";
          setBatchFailure(
            outcome.failed.length === 1
              ? `1 atendimento não pôde ser enviado para a lixeira: ${detail}`
              : `${outcome.failed.length} atendimentos não puderam ser enviados para a lixeira: ${detail}`,
          );
        }
        return;
      }
      setSelected(new Set());
      if (action.type === "restore" || action.type === "restoreMany") {
        if (outcome.succeeded.length > 0) {
          toast({
            title:
              outcome.succeeded.length === 1
                ? "Atendimento restaurado"
                : `${outcome.succeeded.length} atendimentos restaurados`,
            tone: "success",
          });
        }
        if (outcome.failed.length > 0) {
          const detail = outcome.failed[0]?.message ?? "";
          setBatchFailure(
            outcome.failed.length === 1
              ? `1 atendimento não pôde ser restaurado: ${detail}`
              : `${outcome.failed.length} atendimentos não puderam ser restaurados: ${detail}`,
          );
        }
      }
    },
    onSettled: (_data, _error, action) => {
      if (action.type === "trash") setLeavingId(null);
      return refresh(
        action.type === "trash" || action.type === "restoreMany" ? action.rows : [action.row],
      );
    },
  });
  const rows = encounters.data?.encounters ?? [];
  const chosen = rows.filter(({ id }) => selected.has(id));
  const trashSingle = (row: GlobalEncounter) => {
    const index = rows.findIndex((item) => item.id === row.id);
    focusAfterCollapse.current = rows[index + 1]?.id ?? rows[index - 1]?.id ?? null;
    setLeavingId(row.id);
  };
  const open = (
    encounter: { id: string; patientId: string },
    options?: { review?: 1; capture?: 1; info?: 1 },
  ) =>
    navigate({
      to: "/patients/$patientId",
      params: { patientId: encounter.patientId },
      search: { tab: "consulta", encounterId: encounter.id, ...options },
    });

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-5 text-clinical-text">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
          Atendimentos
        </h1>
        {session.isPending ? (
          <Skeleton className="h-10 w-44" />
        ) : canWrite ? (
          <Button onClick={() => setCreating(true)}>
            <Plus size={17} /> Novo Atendimento
          </Button>
        ) : null}
      </header>
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-3">
        <div className="relative min-w-48 flex-1">
          <Search
            aria-hidden="true"
            size={16}
            className="pointer-events-none absolute left-3 top-3.5 text-clinical-muted"
          />
          <Input
            aria-label="Buscar atendimento"
            className="pl-9"
            maxLength={160}
            placeholder="Buscar atendimento em todos os meses..."
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setSelected(new Set());
            }}
          />
        </div>
        {!trashed && searching && (
          <span className="flex items-center gap-2 text-sm text-clinical-muted">
            Busca em todos os meses
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearch("");
                setSelected(new Set());
              }}
            >
              Limpar busca
            </Button>
          </span>
        )}
        {!trashed && !searching && (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              aria-label="Mês anterior"
              onClick={() => {
                setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1));
                setSelected(new Set());
              }}
            >
              <ChevronLeft size={18} />
            </Button>
            <span className="min-w-32 text-center text-sm">
              {monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1)}
            </span>
            <Button
              type="button"
              variant="ghost"
              aria-label="Mês seguinte"
              onClick={() => {
                setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1));
                setSelected(new Set());
              }}
            >
              <ChevronRight size={18} />
            </Button>
          </div>
        )}
        {!trashed && (
          <Select
            className="w-auto"
            aria-label="Status"
            value={status ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              setStatus(value === "completed" || value === "in_progress" ? value : undefined);
              setSelected(new Set());
            }}
          >
            <option value="">Todos</option>
            <option value="in_progress">Em andamento</option>
            <option value="completed">Concluídos</option>
          </Select>
        )}
        <Select
          className="w-auto"
          aria-label="Ordenação"
          value={sort}
          onChange={(event) => {
            const value = event.target.value;
            setSort(value === "oldest" || value === "patient" ? value : "recent");
          }}
        >
          <option value="recent">Mais recentes primeiro</option>
          <option value="oldest">Mais antigos</option>
          <option value="patient">Paciente</option>
        </Select>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="aria-pressed:bg-clinical-surface-subtle"
          aria-pressed={trashed}
          onClick={() => {
            setTrashed(!trashed);
            setSelected(new Set());
            setSelecting(false);
          }}
        >
          <Trash2 size={16} aria-hidden="true" />
          Lixeira
        </Button>
        {canWrite && !trashed && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="aria-pressed:bg-clinical-surface-subtle"
              aria-pressed={selecting}
              onClick={() => {
                setSelecting(!selecting);
                setSelected(new Set());
              }}
            >
              {selecting ? (
                <X size={16} aria-hidden="true" />
              ) : (
                <CheckSquare size={16} aria-hidden="true" />
              )}
              Selecionar atendimentos
            </Button>
            {selecting && chosen.length > 0 && (
              <Button
                variant="secondary"
                disabled={change.isPending}
                onClick={() => change.mutate({ type: "trash", rows: chosen })}
              >
                Enviar selecionados para lixeira ({chosen.length})
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="flex min-h-5 items-center justify-end">
        {encounters.isFetching && !encounters.isPending ? <UpdatingNotice /> : null}
      </div>
      {encounters.isPending && (
        <div className="rounded-xl border border-clinical-border bg-clinical-surface px-4">
          <ListSkeleton rows={5} />
        </div>
      )}
      {encounters.error && (
        <div
          role="alert"
          className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-4 text-sm text-clinical-danger-ink"
        >
          <p className="font-medium">Não foi possível carregar os atendimentos.</p>
          <p className="mt-1">{encounters.error.message}</p>
          <Button variant="secondary" className="mt-2" onClick={() => void encounters.refetch()}>
            Tentar novamente
          </Button>
        </div>
      )}
      {encounters.isSuccess &&
        !encounters.isPlaceholderData &&
        !encounters.isFetching &&
        !rows.length && (
          <EmptyState>
            <span className="grid justify-items-center gap-2">
              <span>
                {trashed
                  ? searching
                    ? "Nenhum atendimento na lixeira corresponde a esta busca."
                    : "A lixeira está vazia."
                  : searching
                    ? status
                      ? `Nenhum atendimento ${status === "completed" ? "concluído" : "em andamento"} corresponde a esta busca em nenhum mês.`
                      : "Nenhum atendimento corresponde a esta busca em nenhum mês."
                    : status
                      ? `Nenhum atendimento ${status === "completed" ? "concluído" : "em andamento"} em ${monthLabel}.`
                      : `Nenhum atendimento em ${monthLabel}.`}
              </span>
              {searching && (
                <Button
                  variant="secondary"
                  className="mt-2"
                  onClick={() => {
                    setSearch("");
                    setSelected(new Set());
                  }}
                >
                  Limpar busca
                </Button>
              )}
            </span>
          </EmptyState>
        )}
      {rows.length > 0 && (
        <ul className="divide-y divide-clinical-border rounded-xl border border-clinical-border bg-clinical-surface">
          {rows.map((row) => (
            <ClickableItem
              as="li"
              key={row.id}
              onActivate={trashed ? undefined : () => void open(row)}
            >
              <CollapseItem
                leaving={leavingId === row.id}
                onCollapsed={() => {
                  change.mutate({ type: "trash", rows: [row] });
                  const target = focusAfterCollapse.current;
                  if (target)
                    document
                      .querySelector<HTMLElement>(`[data-encounter-open="${target}"]`)
                      ?.focus();
                }}
              >
                <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                  {selecting && (
                    <input
                      aria-label={`Selecionar ${row.title}, ${row.patientName}`}
                      type="checkbox"
                      checked={selected.has(row.id)}
                      onChange={(event) => {
                        const next = new Set(selected);
                        if (event.target.checked) next.add(row.id);
                        else next.delete(row.id);
                        setSelected(next);
                      }}
                    />
                  )}
                  <div className="min-w-0 flex-1 basis-40">
                    {trashed ? (
                      <p className="font-semibold">{row.title}</p>
                    ) : (
                      <button
                        data-encounter-open={row.id}
                        className="inline-flex min-h-10 items-center rounded text-left font-semibold hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                        type="button"
                        onClick={() => void open(row)}
                      >
                        {row.title}
                      </button>
                    )}
                    <p className="break-words text-sm text-clinical-muted">
                      {row.patientName} · {formatDate(row.consultationDate)}
                    </p>
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-2">
                    {row.status === "completed" ? (
                      <span className="text-sm text-clinical-muted">Concluído</span>
                    ) : (
                      <Badge tone="blue">Em andamento</Badge>
                    )}
                    {trashed ? (
                      canWrite && (
                        <Button
                          variant="secondary"
                          disabled={change.isPending}
                          onClick={() => change.mutate({ type: "restore", row })}
                        >
                          Restaurar
                        </Button>
                      )
                    ) : canWrite ? (
                      <DropdownMenu
                        label={`Ações de ${row.title}`}
                        align="end"
                        trigger={<MoreHorizontal size={19} aria-hidden="true" />}
                        triggerClassName="flex size-11 items-center justify-center hover:bg-clinical-surface-subtle"
                      >
                        {canWrite && (
                          <DropdownMenuItem
                            onClick={() => {
                              if (row.status === "in_progress") void open(row, { info: 1 });
                              else {
                                change.reset();
                                setRename(row.title);
                                setRenaming(row);
                              }
                            }}
                          >
                            {row.status === "in_progress" ? "Editar informações" : "Renomear"}
                          </DropdownMenuItem>
                        )}
                        {canWrite && row.status === "in_progress" && (
                          <DropdownMenuItem onClick={() => void open(row, { review: 1 })}>
                            Finalizar atendimento
                          </DropdownMenuItem>
                        )}
                        {canWrite && (
                          <DropdownMenuItem onClick={() => trashSingle(row)}>
                            Enviar para lixeira
                          </DropdownMenuItem>
                        )}
                      </DropdownMenu>
                    ) : null}
                  </div>
                </div>
              </CollapseItem>
            </ClickableItem>
          ))}
        </ul>
      )}
      {change.error && !renaming && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {change.error.message}
        </p>
      )}
      {batchFailure && !renaming && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {batchFailure}
        </p>
      )}
      {canWrite && (creating || createRequested) && (
        <StartEncounterDialog
          close={closeCreate}
          onStarted={async (encounter, audio) => {
            setCreating(false);
            await refresh([encounter]);
            await open(encounter, audio ? { capture: 1 } : undefined);
          }}
        />
      )}
      {canWrite && renaming && (
        <dialog
          ref={showDialog}
          className={dialogClass}
          aria-label="Renomear atendimento"
          onCancel={() => setRenaming(null)}
        >
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              change.mutate({ type: "rename", row: renaming, title: rename.trim() });
            }}
          >
            <h2 className="text-lg font-semibold">Renomear atendimento</h2>
            <Field label="Título">
              <Input
                value={rename}
                required
                minLength={2}
                maxLength={200}
                onChange={(event) => setRename(event.target.value)}
              />
            </Field>
            {change.error && <p role="alert">{change.error.message}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setRenaming(null)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={change.isPending || rename.trim().length < 2}>
                Salvar título
              </Button>
            </div>
          </form>
        </dialog>
      )}
    </div>
  );
}

function showDialog(dialog: HTMLDialogElement | null) {
  if (dialog && !dialog.open) dialog.showModal();
}

function StartEncounterDialog({
  close,
  onStarted,
}: {
  close: () => void;
  onStarted: (encounter: { id: string; patientId: string }, audio: boolean) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [patientId, setPatientId] = useState("");
  const [modality, setModality] = useState<EncounterModality>("in_person");
  const [audio, setAudio] = useState(false);
  const [selected, setSelected] = useState<{ id: string; revision: string } | null>(null);
  const [visitType, setVisitType] = useState<ClinicalVisitType | null>(null);
  const [context, setContext] = useState("");
  const [title, setTitle] = useState("");
  const search = useDebouncedValue(name.trim(), 200);
  const patients = useQuery({
    queryKey: queryKeys.patients(search, 0, 8),
    queryFn: ({ signal }) => listPatients(search, { offset: 0, limit: 8 }, signal),
    enabled: search.length >= 2 && !patientId,
  });
  const templates = useQuery({
    queryKey: [...queryKeys.clinicalLibraryRoot, "templates"],
    queryFn: () => listLibraryTemplates(),
  });
  const available = templates.data?.filter(
    (item) =>
      !item.purposeTemplate &&
      (!item.workflow ||
        (item.workflow.kind === "evolution" &&
          (!item.workflow.visitTypes.length ||
            (!!visitType && item.workflow.visitTypes.includes(visitType))))),
  );
  const selectedTemplate = available?.find(
    (item) => item.id === selected?.id && item.contentRevision === selected?.revision,
  );
  const start = useMutation({
    mutationFn: () =>
      startConsultation({
        patientId,
        appointmentId: null,
        modality,
        title: title.trim() || undefined,
        backgroundContext: context.trim(),
        visitType,
        templateId: selectedTemplate?.id ?? null,
        ...(selectedTemplate?.contentRevision && {
          expectedTemplateContentRevision: selectedTemplate.contentRevision,
        }),
      }),
    onSuccess: ({ consultation }) => onStarted(consultation, audio),
  });
  return (
    <dialog
      ref={showDialog}
      className={dialogClass}
      aria-labelledby="start-encounter-heading"
      onCancel={close}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            patientId &&
            !templates.isPending &&
            !start.isPending &&
            !(selected && !selectedTemplate)
          )
            start.mutate();
        }}
      >
        <h2 id="start-encounter-heading" className="text-lg font-semibold">
          Iniciar Atendimento
        </h2>
        <div className="grid gap-2">
          <Field label="Paciente">
            <Input
              placeholder="Nome ou CPF"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setPatientId("");
              }}
            />
          </Field>
          {!patientId && search.length >= 2 && (
            <div aria-label="Resultados de pacientes" className="grid gap-1">
              {patients.isFetching && (
                <LoadingNotice kind="search">Buscando pacientes...</LoadingNotice>
              )}
              {patients.error && <p role="alert">{patients.error.message}</p>}
              {patients.data?.patients.length === 0 && (
                <p className="text-sm text-clinical-muted">Nenhum paciente encontrado.</p>
              )}
              {patients.data?.patients.map((patient) => (
                <Button
                  type="button"
                  key={patient.id}
                  variant="secondary"
                  onClick={() => {
                    setName(patient.fullName);
                    setPatientId(patient.id);
                  }}
                >
                  {patient.fullName} · {formatDate(patient.dateOfBirth)}
                </Button>
              ))}
            </div>
          )}
        </div>
        <details className="grid gap-3">
          <summary className="min-h-9 cursor-pointer list-none rounded-sm py-1 text-sm font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary [&::-webkit-details-marker]:hidden">
            Opções do atendimento
          </summary>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Modalidade">
              <Select
                value={modality}
                onChange={(event) =>
                  setModality(event.target.value === "telemedicine" ? "telemedicine" : "in_person")
                }
              >
                <option value="in_person">Presencial</option>
                <option value="telemedicine">Telemedicina</option>
              </Select>
            </Field>
            <Field label="Áudio">
              <Select
                value={audio ? "yes" : "no"}
                onChange={(event) => setAudio(event.target.value === "yes")}
              >
                <option value="no">Sem áudio</option>
                <option value="yes">Com transcrição de áudio</option>
              </Select>
            </Field>
          </div>
          <Field label="Tipo de consulta">
            <Select
              value={visitType ?? ""}
              onChange={(event) => {
                setVisitType(
                  clinicalVisitTypes.find(([id]) => id === event.target.value)?.[0] ?? null,
                );
                setSelected(null);
              }}
            >
              <option value="">Não informado</option>
              {clinicalVisitTypes.map(([id, visitLabel]) => (
                <option key={id} value={id}>
                  {visitLabel}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Modelo inicial">
            <Select
              value={selectedTemplate?.id ?? ""}
              disabled={templates.isPending}
              onChange={(event) => {
                const item = available?.find((t) => t.id === event.target.value);
                setSelected(
                  item?.contentRevision ? { id: item.id, revision: item.contentRevision } : null,
                );
              }}
            >
              <option value="">Evolução em branco</option>
              {available?.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.isFavorite ? "★ " : ""}
                  {template.title}
                  {template.isDefault ? " (Padrão)" : ""}
                </option>
              ))}
            </Select>
          </Field>
          {selectedTemplate && (
            <p className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-clinical-surface-subtle p-2 text-sm">
              Conteúdo inicial a conferir: {richTextToPlainText(selectedTemplate.contentJson)}
            </p>
          )}
          <Field label="Título do atendimento">
            <Input
              value={title}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Atendimento"
            />
          </Field>
          <Field label="Contexto prévio do paciente">
            <Textarea
              value={context}
              maxLength={8000}
              placeholder="Medicamentos, exames e registros anteriores"
              onChange={(event) => setContext(event.target.value)}
            />
          </Field>
        </details>
        {templates.error && (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            Não foi possível carregar os modelos. Você pode iniciar com a evolução em branco ou{" "}
            <button
              type="button"
              className="font-medium underline"
              onClick={() => void templates.refetch()}
            >
              tentar carregar os modelos novamente
            </button>
            .
          </p>
        )}
        {selected && !selectedTemplate && (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            O modelo mudou. Abra as opções e selecione novamente ou escolha a evolução em branco.
          </p>
        )}
        {start.error && <p role="alert">{start.error.message}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close} disabled={start.isPending}>
            Cancelar
          </Button>
          <Button
            type="submit"
            disabled={
              !patientId ||
              templates.isPending ||
              start.isPending ||
              title.trim().length === 1 ||
              Boolean(selected && !selectedTemplate)
            }
          >
            {start.isPending ? "Iniciando..." : "Iniciar atendimento"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
