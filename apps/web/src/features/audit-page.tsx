import type { AuditEntityType, AuditEvent } from "@pluma/contracts/audit";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { auditTypeLabel } from "@pluma/shared/audit-labels";
import { useToast } from "@pluma/ui";
import { useState } from "react";
import { getSession, listAuditEvents, queryKeys } from "../lib/api";
import { ListSkeleton } from "../components/page-skeleton";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
} from "../components/ui/primitives";

function isFailureEvent(event: AuditEvent): boolean {
  return (
    event.type === "JobFailed.v1" ||
    event.type === "AuthenticationFailed.v1" ||
    event.type === "restore.failed"
  );
}

function isReadEvent(event: AuditEvent): boolean {
  return (
    event.type === "ClinicalDataAccessed.v1" ||
    event.type === "RecordAccessed.v1" ||
    event.type === "PatientSearchPerformed.v1"
  );
}

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function normalizeSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

function matchesSearch(event: AuditEvent, search: string): boolean {
  return [
    auditTypeLabel(event.type),
    entityTypeLabels[event.entityType],
    event.entityId,
    event.actorUserId ?? "",
    ...Object.values(event.metadata).map((value) => JSON.stringify(value)),
  ].some((value) => normalizeSearch(value).includes(search));
}

function formatAuditDate(date: string): string {
  return new Date(date).toLocaleString("pt-BR");
}

function csvCell(value: string): string {
  const text = /^[\t\r\n]|^\s*[=+@-]/u.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}

function downloadAuditCsv(events: readonly AuditEvent[]): void {
  const rows = events.map((event) =>
    [
      formatAuditDate(event.createdAt),
      auditTypeLabel(event.type),
      entityTypeLabels[event.entityType],
      event.entityId,
      event.actorUserId ?? "",
    ]
      .map(csvCell)
      .join(","),
  );
  const csv = ["Data/Hora,Ação,Tipo,Registro,Usuário", ...rows].join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "auditoria.csv";
  link.click();
  URL.revokeObjectURL(url);
}

export function AuditPage() {
  const { toast } = useToast();
  const sessionQuery = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canReadAudit = roleHasPermission(sessionQuery.data?.user?.role ?? "viewer", "audit:read");
  const auditQuery = useQuery({
    queryKey: queryKeys.auditEvents,
    queryFn: listAuditEvents,
    enabled: canReadAudit,
  });
  const [search, setSearch] = useState("");
  const [entityFilter, setEntityFilter] = useState("");
  const [period, setPeriod] = useState({ days: 0, start: 0 });
  const [hideReads, setHideReads] = useState(true);
  const events = auditQuery.data?.auditEvents ?? [];
  const entityTypes = [...new Set(events.map((event) => event.entityType))].toSorted(
    (first, second) => entityTypeLabels[first].localeCompare(entityTypeLabels[second], "pt-BR"),
  );
  const searchTerm = normalizeSearch(search.trim());
  const matchingEvents = events.filter(
    (event) =>
      (!entityFilter || event.entityType === entityFilter) &&
      (!period.days || Date.parse(event.createdAt) >= period.start) &&
      (!searchTerm || matchesSearch(event, searchTerm)),
  );
  const visibleEvents = hideReads
    ? matchingEvents.filter((event) => !isReadEvent(event) && event.type !== "JobProgressed.v1")
    : matchingEvents;
  const hiddenReads = matchingEvents.length - visibleEvents.length;

  function changePeriod(days: number): void {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (days - 1));
    setPeriod({ days, start: days ? start.getTime() : 0 });
  }

  async function copyId(id: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(id);
      toast({ title: "ID copiado", tone: "success" });
    } catch {
      toast({ title: "Não foi possível copiar o ID", tone: "error" });
    }
  }

  if (!sessionQuery.isPending && !canReadAudit) {
    return (
      <Panel>
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text">
          Acesso restrito
        </h1>
        <p className="mt-2 text-sm text-clinical-muted">
          Seu perfil não possui permissão para consultar a auditoria. Solicite acesso a um
          administrador se isso fizer parte da sua função.
        </p>
        <Link
          className="mt-4 inline-flex min-h-11 items-center rounded-md border border-clinical-border-strong px-3 text-sm font-medium text-clinical-text"
          to="/"
        >
          Voltar ao painel
        </Link>
      </Panel>
    );
  }

  return (
    <div className="grid gap-5">
      <div>
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
          Auditoria
        </h1>
      </div>

      <Panel>
        <SectionHeader title="Eventos recentes" />
        {events.length > 0 ? (
          <div className="mb-4 grid gap-3">
            <details className="grid gap-3">
              <summary className="min-h-9 cursor-pointer rounded-sm py-1 font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary">
                Buscar e filtrar
              </summary>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]">
                <Field label="Buscar eventos">
                  <Input
                    type="search"
                    placeholder="Buscar ação, registro ou ID..."
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </Field>
                <Field label="Tipo de registro">
                  <Select
                    value={entityFilter}
                    onChange={(event) => setEntityFilter(event.target.value)}
                  >
                    <option value="">Todos os tipos</option>
                    {entityTypes.map((type) => (
                      <option value={type} key={type}>
                        {entityTypeLabels[type]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Período">
                  <Select
                    value={period.days}
                    onChange={(event) => changePeriod(Number(event.target.value))}
                  >
                    <option value={0}>Todos os períodos</option>
                    <option value={1}>Hoje</option>
                    <option value={7}>Últimos 7 dias</option>
                    <option value={30}>Últimos 30 dias</option>
                  </Select>
                </Field>
              </div>
            </details>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex min-h-9 flex-wrap items-center gap-x-2 text-sm text-clinical-text">
                <input
                  type="checkbox"
                  checked={hideReads}
                  onChange={(event) => setHideReads(event.target.checked)}
                  className="size-4 accent-clinical-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
                />
                Apenas alterações (ocultar leituras e progresso de tarefas)
                {hiddenReads > 0 ? (
                  <span className="text-xs text-clinical-muted">
                    · {hiddenReads} {hiddenReads === 1 ? "oculta" : "ocultas"}
                  </span>
                ) : null}
              </label>
              <Button
                type="button"
                variant="secondary"
                disabled={!visibleEvents.length}
                onClick={() => {
                  downloadAuditCsv(visibleEvents);
                  toast({ title: "Auditoria exportada em CSV", tone: "success" });
                }}
              >
                Exportar CSV
              </Button>
            </div>
          </div>
        ) : null}
        {sessionQuery.isPending || auditQuery.isLoading ? (
          <ListSkeleton rows={5} />
        ) : visibleEvents.length > 0 ? (
          <div className="divide-y divide-clinical-border">
            {visibleEvents.map((event) => (
              <article key={event.id} className="group py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-clinical-text">
                      {auditTypeLabel(event.type)}
                    </span>
                    {isFailureEvent(event) ? <Badge tone="red">Falha</Badge> : null}
                    {isReadEvent(event) ? (
                      <span className="text-xs text-clinical-muted">Leitura</span>
                    ) : null}
                  </div>
                  <time
                    dateTime={event.createdAt}
                    className="text-xs text-clinical-muted tabular-nums"
                  >
                    {formatAuditDate(event.createdAt)}
                  </time>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-clinical-muted">
                  <span>
                    {entityTypeLabels[event.entityType]} ·{" "}
                    <span title={event.entityId} className="font-mono text-xs">
                      {shortId(event.entityId)}
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                    onClick={() => void copyId(event.entityId)}
                  >
                    Copiar ID
                  </Button>
                  {event.actorUserId ? (
                    sessionQuery.data?.user?.id === event.actorUserId &&
                    sessionQuery.data.user.name ? (
                      <span>{sessionQuery.data.user.name}</span>
                    ) : (
                      <span>
                        Usuário{" "}
                        <span title={event.actorUserId} className="font-mono text-xs">
                          {shortId(event.actorUserId)}
                        </span>
                      </span>
                    )
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        ) : hiddenReads > 0 ? (
          <EmptyState>
            <p>Os eventos encontrados são consultas de leitura ou progresso de tarefas.</p>
            <Button
              type="button"
              variant="secondary"
              className="mt-3"
              onClick={() => setHideReads(false)}
            >
              Mostrar ocultos ({hiddenReads})
            </Button>
          </EmptyState>
        ) : events.length ? (
          <EmptyState>Nenhum evento corresponde aos filtros.</EmptyState>
        ) : auditQuery.isError ? (
          <div
            className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-4 text-sm text-clinical-text"
            role="alert"
          >
            <p>Não foi possível carregar a auditoria.</p>
            <Button className="mt-3" variant="secondary" onClick={() => void auditQuery.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : (
          <EmptyState>Nenhum evento de auditoria disponível.</EmptyState>
        )}
      </Panel>
    </div>
  );
}

const entityTypeLabels = {
  user: "usuário",
  patient: "paciente",
  consultation: "atendimento",
  encounterDocument: "documento do atendimento",
  letterhead: "papel timbrado",
  documentTemplate: "modelo de documento",
  savedPrompt: "prompt salvo",
  assistantMemory: "memória do assistente",
  knowledgeDocument: "base de conhecimento",
  assistantThread: "conversa do assistente",
  clinicService: "serviço da clínica",
  clinicLocation: "local de atendimento",
  scheduleAvailability: "disponibilidade da agenda",
  scheduleBlock: "bloqueio de agenda",
  holidayPreference: "feriados da agenda",
  waitlistEntry: "lista de espera",
  patientGroup: "grupo de pacientes",
  patientExtended: "cadastro estendido do paciente",
  pendingItem: "pendência",
  notificationAlert: "aviso",
  notificationPreferences: "preferências de notificação",
  apiKey: "chave de API",
  mcpServer: "servidor MCP",
  googleCalendarBinding: "vínculo Google Agenda",
  prescription: "receita",
  examOrderItem: "acompanhamento de exame",
  examRequest: "solicitação de exame",
  patientDocument: "documento do paciente",
  patientSafetyEntry: "item de segurança clínica",
  medicalCertificate: "atestado",
  clinicalRevision: "revisão clínica",
  pairingToken: "token de pareamento",
  appointment: "agendamento",
  clinicalSummary: "resumo clínico",
  vitalSigns: "sinais vitais",
  labResult: "resultado laboratorial",
  acceptedScore: "escore clínico aceito",
  scribeGeneration: "proposta do Scribe",
  scribeDecision: "revisão de uso do Scribe",
  transcriptFinal: "transcrição",
  settings: "configurações",
  session: "sessão",
  vault: "cofre",
  credential: "credencial",
  verification: "verificação",
  draft: "rascunho",
} satisfies Record<AuditEntityType, string>;
