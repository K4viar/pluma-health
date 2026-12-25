import { chartEncounterKey, type ChartEncounter } from "@pluma/client-runtime/chart-encounter";
import { consultationAllowsAi } from "@pluma/contracts/consultation";
import {
  labAnalyteLabel,
  labCollectionDateLabel,
  labValueLabel,
} from "@pluma/client-runtime/lab-review";
import { reviewPresentation } from "@pluma/client-runtime/safety-review";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, Download, ArrowRight, Printer } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button, Panel, SectionHeader } from "../../components/ui/primitives";
import {
  type clinicalApi,
  type getClinicalSummary,
  type listConsultations,
  type listPrescriptions,
  type listCertificates,
  type listExamRequests,
  type listPatientDocuments,
  type listPatientSafetyEntries,
  type listVitalSigns,
  listAppointments,
  queryKeys,
} from "../../lib/api";
import { getActiveApiBaseUrl } from "../../lib/api/client";
import { NewPending } from "../pending/new-pending";
import { localCalendarDay, calendarDayWindow } from "@pluma/shared/agenda-calendar";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import { ClinicalSummaryPanel } from "./clinical-summary-panel";
import { certificateLabel, formatDate, formatDateTime } from "./helpers";
import { LabsPanel } from "./labs-panel";
import { SafetyEntriesPanel } from "./safety-panel";
import type { Patient, Tab } from "./types";
import { VitalsPanel } from "./vitals-panel";
import { OverviewAiSummary } from "./overview-ai-summary";
import {
  buildLabChartGroups,
  buildVitalChartGroups,
  hasLabTrend,
  hasVitalTrend,
} from "@pluma/client-runtime/clinical-trends";
import { OverviewTrends } from "./overview-trends";
import { latestMeasurements, latestVitalValues, vitalSummarySourceVersion } from "./overview-data";

type Resource<T> = UseQueryResult<T>;

type OverviewProps = {
  patient: Patient;
  canWrite: boolean;
  encounterContext: ChartEncounter;
  summary: Resource<Awaited<ReturnType<typeof getClinicalSummary>>>;
  safety: Resource<Awaited<ReturnType<typeof listPatientSafetyEntries>>>;
  vitals: Resource<Awaited<ReturnType<typeof listVitalSigns>>>;
  longitudinal: Resource<Awaited<ReturnType<typeof clinicalApi.getPatientLongitudinalContext>>>;
  consultations: Resource<Awaited<ReturnType<typeof listConsultations>>>;
  exams: Resource<Awaited<ReturnType<typeof listExamRequests>>>;
  prescriptions: Resource<Awaited<ReturnType<typeof listPrescriptions>>>;
  certificates: Resource<Awaited<ReturnType<typeof listCertificates>>>;
  documents: Resource<Awaited<ReturnType<typeof listPatientDocuments>>>;
  refreshers: Record<"summary" | "safety" | "vitals" | "longitudinal", () => Promise<void>>;
};

function Muted({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-clinical-muted">{children}</p>;
}

function ResourceContent<T>({
  query,
  children,
  errorMessage = "Não foi possível carregar esta seção.",
}: {
  query: Resource<T>;
  children: (data: T) => ReactNode;
  errorMessage?: string;
}) {
  if (query.isError) {
    return (
      <div className="grid gap-1 text-sm text-clinical-danger-ink" role="alert">
        {errorMessage}
        <Button
          size="sm"
          variant="secondary"
          className="justify-self-start"
          onClick={() => void query.refetch()}
        >
          Tentar novamente
        </Button>
      </div>
    );
  }
  if (query.isPending) return <output className="text-xs text-clinical-muted">Carregando…</output>;
  return <>{children(query.data)}</>;
}

function Disclosure({
  label,
  children,
}: {
  label: string;
  children: ReactNode | ((expanded: boolean) => ReactNode);
}) {
  const [state, setState] = useState<"initial" | "open" | "closed">("initial");
  return (
    <details
      className="group mt-3 border-t border-clinical-border pt-2"
      onToggle={(event) => {
        setState(event.currentTarget.open ? "open" : "closed");
      }}
    >
      <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 rounded-sm text-xs font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary [&::-webkit-details-marker]:hidden">
        {label}
        <ChevronDown
          size={16}
          aria-hidden="true"
          className="shrink-0 transition-transform group-open:rotate-180"
        />
      </summary>
      {state !== "initial" ? (
        <div className="mt-2 min-w-0">
          {typeof children === "function" ? children(state === "open") : children}
        </div>
      ) : null}
    </details>
  );
}

type PreviewRow = {
  id: string;
  title: string;
  detail?: string;
  value?: string;
  date?: string;
  action?: ReactNode;
  emphasis?: boolean;
};

function PreviewList({
  rows,
  empty,
  limit = 4,
}: {
  rows: PreviewRow[];
  empty: string;
  limit?: number;
}) {
  const [visibleLimit, setVisibleLimit] = useState(limit);
  if (!rows.length) return <Muted>{empty}</Muted>;
  return (
    <>
      <ul className="divide-y divide-clinical-border">
        {rows.slice(0, visibleLimit).map((row) => (
          <li
            key={row.id}
            className={`min-w-0 py-2 first:pt-0 last:pb-0 ${
              row.action
                ? "relative -mx-2 rounded-md px-2 transition-colors duration-[var(--motion-duration-fast)] has-[a:not([download])]:hover:bg-clinical-surface-subtle has-[a:not([download])]:focus-within:bg-clinical-surface-subtle has-[a:not([download])]:focus-within:ring-2 has-[a:not([download])]:focus-within:ring-clinical-primary/40"
                : ""
            }`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <p className="min-w-0 break-words text-sm font-medium text-clinical-text [overflow-wrap:anywhere]">
                {row.title}
              </p>
              {row.value ? (
                <span className="break-words text-sm font-semibold tabular-nums text-clinical-text [overflow-wrap:anywhere]">
                  {row.value}
                </span>
              ) : null}
              {row.date && !row.value ? (
                <span
                  className={`text-xs tabular-nums ${row.emphasis ? "font-medium text-clinical-danger-ink" : "text-clinical-muted"}`}
                >
                  {row.date}
                </span>
              ) : null}
            </div>
            {row.date && row.value ? (
              <p className="mt-0.5 text-xs tabular-nums text-clinical-muted">{row.date}</p>
            ) : null}
            {row.detail ? (
              <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-clinical-muted [overflow-wrap:anywhere]">
                {row.detail}
              </p>
            ) : null}
            {row.action ? (
              <div className="mt-1 [&_a:not([download])]:after:absolute [&_a:not([download])]:after:inset-0 [&_a:not([download])]:after:rounded-md">
                {row.action}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {rows.length > visibleLimit ? (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={() => setVisibleLimit(visibleLimit + 20)}
        >
          Mostrar mais ({rows.length - visibleLimit})
        </Button>
      ) : null}
      {visibleLimit > limit && rows.length > limit ? (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setVisibleLimit(limit)}>
          Mostrar menos
        </Button>
      ) : null}
    </>
  );
}

function DocumentPreviewGroup<T>({
  title,
  query,
  rows,
  action,
  empty,
  limit = 3,
}: {
  title: string;
  query: Resource<T>;
  rows: (data: T) => PreviewRow[];
  action: ReactNode;
  empty: string;
  limit?: number;
}) {
  const items = query.isSuccess ? rows(query.data) : null;
  return (
    <section className="min-w-0 py-2 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h3 className="text-sm font-medium text-clinical-text">
          {title}
          {items ? (
            <span className="ml-1.5 text-xs font-normal text-clinical-muted tabular-nums">
              ({items.length})
            </span>
          ) : null}
        </h3>
        {action}
      </div>
      <ResourceContent query={query}>
        {() =>
          items?.length ? (
            <div className="mt-1.5">
              <PreviewList rows={items} empty={empty} limit={limit} />
            </div>
          ) : (
            <Muted>{empty}</Muted>
          )
        }
      </ResourceContent>
    </section>
  );
}

function ExpandableNarrative({ value, limit = 480 }: { value: string; limit?: number }) {
  const [expanded, setExpanded] = useState(false);
  const needsExpansion = value.length > limit;
  const boundary = value.lastIndexOf(" ", limit);
  const excerpt = needsExpansion
    ? value.slice(0, boundary > limit / 2 ? boundary : limit).trimEnd()
    : value;
  return (
    <>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-clinical-text [overflow-wrap:anywhere]">
        {expanded || !needsExpansion ? value : excerpt.replace(/\n{2,}/gu, "\n") + "…"}
      </p>
      {needsExpansion ? (
        <Button
          size="sm"
          variant="ghost"
          className="mt-1"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Recolher texto" : "Ler texto completo"}
        </Button>
      ) : null}
    </>
  );
}

function SummaryText({
  title,
  value,
  compact = false,
}: {
  title: string;
  value: string;
  compact?: boolean;
}) {
  if (!value.trim()) return null;
  return (
    <section className="min-w-0" aria-label={title}>
      <h3 className="mb-1 text-xs font-medium text-clinical-muted">{title}</h3>
      {compact ? (
        <ExpandableNarrative value={value} limit={240} />
      ) : (
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-clinical-text [overflow-wrap:anywhere]">
          {value}
        </p>
      )}
    </section>
  );
}

const safetySections: { category: PatientSafetyEntry["category"]; title: string }[] = [
  { category: "allergy", title: "Alergias" },
  { category: "alert", title: "Alertas" },
  { category: "problem", title: "Problemas ativos" },
  { category: "medication", title: "Medicamentos registrados" },
];

const printLink = (
  type: "prescriptions" | "exam-requests" | "certificates",
  id: string,
  title: string,
) => (
  <a
    href={`/print/${type}/${encodeURIComponent(id)}`}
    target="_blank"
    rel="noreferrer"
    className="inline-flex min-h-8 items-center gap-1 rounded-sm text-xs font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
  >
    <Printer size={13} aria-hidden="true" />
    Abrir documento e opções de entrega<span className="sr-only">: {title}</span>
  </a>
);

const overviewSections = [
  ["overview-safety", "Segurança"],
  ["overview-next", "Próximos passos"],
  ["overview-vitals", "Sinais vitais"],
  ["overview-labs", "Resultados"],
  ["overview-history", "Atendimentos"],
  ["overview-documents", "Documentos"],
  ["overview-registration", "Cadastro"],
] as const;

function OverviewShortcuts() {
  return overviewSections.map(([id, label]) => (
    <a
      key={id}
      href={"#" + id}
      onClick={(event) => {
        const menu = event.currentTarget.closest("details");
        if (menu) menu.open = false;
      }}
      className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-clinical-primary hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
    >
      {label}
    </a>
  ));
}

export function PatientOverview({
  patient,
  encounterContext,
  canWrite,
  summary,
  safety,
  vitals,
  longitudinal,
  consultations,
  exams,
  prescriptions,
  certificates,
  documents,
  refreshers,
}: OverviewProps) {
  const verified = encounterContext.kind !== "unresolved";
  const consultationId = encounterContext.kind === "active" ? encounterContext.encounter.id : null;
  const contextKey = verified ? chartEncounterKey(encounterContext) : undefined;
  const contextUnavailable = (
    <Muted>O atendimento precisa ser confirmado para editar os registros.</Muted>
  );
  const encounterSummaries = consultations.data?.consultations;
  const from = calendarDayWindow(localCalendarDay(new Date())).startsFrom;
  const [creatingPending, setCreatingPending] = useState(false);
  const profile = useQuery({
    queryKey: workspaceKey("profile", patient.id),
    queryFn: () => workspaceApi.getExtended(patient.id),
  });
  const groups = useQuery({
    queryKey: workspaceKey("groups"),
    queryFn: workspaceApi.listGroups,
  });
  const pending = useQuery({
    queryKey: workspaceKey("pending", "all", "open", patient.id),
    queryFn: () =>
      workspaceApi.listPending({ patientId: patient.id, status: "open", scope: "all" }),
  });
  const appointments = useQuery({
    queryKey: queryKeys.appointments(JSON.stringify(["patient-overview", patient.id, from])),
    queryFn: () =>
      listAppointments({
        patientId: patient.id,
        startsFrom: from,
        status: "scheduled",
        limit: 5,
        offset: 0,
      }),
  });
  const recordLink = (encounterId: string, label: string) => (
    <Link
      to="/patients/$patientId"
      params={{ patientId: patient.id }}
      search={{ tab: "consulta", encounterId }}
      className="inline-flex min-h-8 items-center gap-1 rounded-sm text-xs font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
    >
      {label}
      <ArrowRight size={12} aria-hidden="true" />
    </Link>
  );
  const tabAction = (tab: Tab, label: string, hash = "") => (
    <Link
      to="/patients/$patientId"
      params={{ patientId: patient.id }}
      search={{ tab }}
      hash={hash}
      className="inline-flex min-h-9 items-center rounded-sm px-2 text-xs font-medium text-clinical-primary hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
    >
      {label}
    </Link>
  );
  return (
    <div className="grid min-w-0 gap-3">
      <nav aria-label="Atalhos da visão geral" className="no-print">
        <div className="hidden items-center gap-x-1 rounded-card border border-clinical-border bg-clinical-surface px-2 py-1 lg:flex lg:flex-wrap">
          <span className="px-1.5 text-xs font-medium text-clinical-muted">Ir para</span>
          <OverviewShortcuts />
        </div>
        <details className="group rounded-card border border-clinical-border bg-clinical-surface px-3 py-1 lg:hidden">
          <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between text-sm font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary [&::-webkit-details-marker]:hidden">
            Ir para seção
            <ChevronDown
              size={15}
              aria-hidden="true"
              className="transition-transform group-open:rotate-180"
            />
          </summary>
          <div className="flex flex-wrap items-center gap-1 border-t border-clinical-border py-2">
            <OverviewShortcuts />
          </div>
        </details>
      </nav>
      <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-3">
          <div
            id="overview-summary"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader title="Resumo clínico" description="Registro do profissional" />
              <ResourceContent query={summary}>
                {({ clinicalSummary: data }) => (
                  <>
                    <div className="grid gap-3">
                      <SummaryText
                        title="História relevante"
                        value={data.relevantHistory}
                        compact
                      />
                      <SummaryText title="Notas importantes" value={data.importantNotes} compact />
                      <SummaryText
                        title="Problemas descritos no resumo"
                        value={data.activeProblems}
                      />
                      <SummaryText title="Alergias descritas no resumo" value={data.allergies} />
                      <SummaryText
                        title="Medicamentos descritos no resumo"
                        value={data.currentMedications}
                      />
                      {![
                        data.relevantHistory,
                        data.importantNotes,
                        data.activeProblems,
                        data.allergies,
                        data.currentMedications,
                      ].some((value) => value.trim()) ? (
                        <Muted>Nenhum resumo clínico registrado.</Muted>
                      ) : (
                        <Muted>Última atualização: {formatDateTime(data.updatedAt)}</Muted>
                      )}
                    </div>
                    <Disclosure
                      label={canWrite ? "Editar resumo e ver revisões" : "Ver revisões do resumo"}
                    >
                      <ClinicalSummaryPanel
                        canWrite={canWrite}
                        patientId={patient.id}
                        summary={data}
                        onSaved={refreshers.summary}
                      />
                    </Disclosure>
                  </>
                )}
              </ResourceContent>
              {canWrite ? (
                <OverviewAiSummary
                  patientId={patient.id}
                  ready={
                    summary.isSuccess &&
                    safety.isSuccess &&
                    consultations.isSuccess &&
                    vitals.isSuccess &&
                    longitudinal.isSuccess &&
                    ![summary, safety, consultations, vitals, longitudinal].some(
                      (query) => query.isFetching,
                    )
                  }
                  sourceVersion={JSON.stringify([
                    patient.updatedAt,
                    summary.data?.clinicalSummary.updatedAt,
                    safety.data?.entries.map(({ id, updatedAt }) => [id, updatedAt]),
                    consultations.data?.consultations
                      .filter(({ status }) => status === "completed")
                      .map(({ id, updatedAt }) => [id, updatedAt]),
                    vitalSummarySourceVersion(vitals.data?.vitalSigns ?? []),
                    longitudinal.data?.labs.map(({ id, revision, sourceHead, pendingConflict }) => [
                      id,
                      revision,
                      sourceHead,
                      pendingConflict?.alternativeHeads,
                    ]),
                  ])}
                  revisionSources={[
                    { id: patient.id, type: "clinicalSummary" },
                    ...(safety.data?.entries.map(({ id }) => ({
                      id,
                      type: "patientSafetyEntry" as const,
                    })) ?? []),
                    ...(longitudinal.data?.labs.map(({ id }) => ({
                      id,
                      type: "labResult" as const,
                    })) ?? []),
                  ]}
                  completedIds={
                    consultations.data?.consultations
                      .filter(({ status }) => status === "completed")
                      .map(({ id }) => id) ?? []
                  }
                />
              ) : null}
            </Panel>
          </div>
        </div>
        <div className="grid min-w-0 gap-3">
          <div
            id="overview-next"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader
                title="Próximos passos"
                action={
                  <Link
                    className="rounded-sm text-xs font-medium text-clinical-primary focus-visible:outline-2 focus-visible:outline-clinical-primary"
                    to="/pending"
                    search={{ patientId: patient.id }}
                  >
                    Pendências do paciente
                  </Link>
                }
              />
              <h3 className="mb-2 text-xs font-medium text-clinical-muted">
                Agendamentos a partir de hoje
              </h3>
              <ResourceContent query={appointments}>
                {({ appointments: items, total }) => (
                  <>
                    <PreviewList
                      rows={items.map((item) => ({
                        id: item.id,
                        title: item.reason || "Consulta agendada",
                        date: formatDateTime(item.startsAt),
                        action: (
                          <Link
                            to="/agenda"
                            search={{
                              date: localCalendarDay(new Date(item.startsAt)),
                            }}
                            className="inline-flex min-h-8 items-center text-xs font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                          >
                            Abrir na agenda
                          </Link>
                        ),
                      }))}
                      empty="Nenhum agendamento a partir de hoje."
                    />
                    {total > items.length ? <Muted>{total} agendamentos no total.</Muted> : null}
                    {canWrite ? (
                      <Link
                        to="/agenda"
                        search={{ new: 1, patientId: patient.id }}
                        className="mt-2 inline-flex min-h-9 items-center rounded-sm text-xs font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                      >
                        Agendar atendimento
                      </Link>
                    ) : null}
                  </>
                )}
              </ResourceContent>
              <div className="mt-3 border-t border-clinical-border pt-3">
                <h3 className="mb-2 text-xs font-medium text-clinical-muted">
                  Pendências abertas deste paciente
                </h3>
                <ResourceContent query={pending}>
                  {({ items }) => (
                    <PreviewList
                      rows={items
                        .toSorted(
                          (a, b) =>
                            Number(b.priority === "high") - Number(a.priority === "high") ||
                            (a.dueAt ? Date.parse(a.dueAt) : Infinity) -
                              (b.dueAt ? Date.parse(b.dueAt) : Infinity),
                        )
                        .map((item) => ({
                          id: item.id,
                          title: item.title,
                          detail: item.description,
                          date: [
                            item.priority === "high" ? "Prioridade alta" : "",
                            item.dueAt ? formatDateTime(item.dueAt) : "Sem prazo",
                          ]
                            .filter(Boolean)
                            .join(" · "),
                          emphasis: item.priority === "high",
                        }))}
                      empty="Nenhuma pendência vinculada."
                    />
                  )}
                </ResourceContent>
                {canWrite ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-2"
                    onClick={() => setCreatingPending(true)}
                  >
                    Nova pendência
                  </Button>
                ) : null}
              </div>
              <ResourceContent query={consultations}>
                {({ consultations: items }) => {
                  const last = items
                    .filter((item) => item.status === "completed")
                    .toSorted(
                      (a, b) =>
                        Date.parse(b.consultationDate) - Date.parse(a.consultationDate) ||
                        Date.parse(b.startedAt) - Date.parse(a.startedAt),
                    )[0];
                  return last?.plan.trim() ? (
                    <div className="mt-3 border-t border-clinical-border pt-3">
                      <h3 className="mb-1 text-xs font-medium text-clinical-muted">
                        Plano do último atendimento concluído
                      </h3>
                      <ExpandableNarrative value={last.plan} />
                      <Muted>
                        Registrado em {formatDate(last.consultationDate)}. Não representa
                        confirmação de execução.
                      </Muted>
                      {recordLink(last.id, "Abrir atendimento de origem")}
                    </div>
                  ) : null;
                }}
              </ResourceContent>
              <div className="mt-3 border-t border-clinical-border pt-3">
                <h3 className="mb-2 text-xs font-medium text-clinical-muted">Metas de cuidado</h3>
                <ResourceContent query={profile}>
                  {({ profile: data }) => (
                    <PreviewList
                      rows={data.careGoals
                        .filter((goal) => goal.status === "active")
                        .map((goal) => ({
                          id: goal.id,
                          title: goal.title,
                          detail: goal.notes,
                          ...(goal.targetDate ? { date: formatDate(goal.targetDate) } : {}),
                        }))}
                      empty="Nenhuma meta ativa."
                    />
                  )}
                </ResourceContent>
              </div>
            </Panel>
          </div>
          <div
            id="overview-vitals"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader title="Sinais vitais" />
              <ResourceContent query={vitals}>
                {({ vitalSigns }) => {
                  const latest = vitalSigns.toSorted(
                    (a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt),
                  )[0];
                  const values = latestVitalValues(vitalSigns);
                  return (
                    <>
                      {latest ? (
                        <>
                          <Muted>Último valor de cada parâmetro, com sua data de aferição.</Muted>
                          {values.length ? (
                            <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                              {values.map(({ label, values: readings, takenAt }) => (
                                <div
                                  key={label}
                                  className="min-w-0 rounded-md bg-clinical-surface-subtle p-2"
                                >
                                  <dt className="text-xs text-clinical-muted">{label}</dt>
                                  <dd className="mt-1 break-words text-sm font-medium tabular-nums">
                                    {readings.join(" · ")}
                                    {readings.length > 1 ? (
                                      <span className="block text-xs font-normal text-clinical-muted">
                                        Registros no mesmo horário
                                      </span>
                                    ) : null}
                                  </dd>
                                  <dd className="mt-0.5 text-[11px] tabular-nums text-clinical-muted">
                                    {formatDateTime(takenAt)}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          ) : (
                            <Muted>Nenhum parâmetro mensurável registrado.</Muted>
                          )}
                          {latest.notes ? (
                            <p className="mt-2 whitespace-pre-wrap break-words text-sm">
                              {latest.notes}
                              <span className="block text-xs text-clinical-muted">
                                {formatDateTime(latest.takenAt)}
                              </span>
                            </p>
                          ) : null}
                        </>
                      ) : (
                        <Muted>Nenhum sinal vital registrado.</Muted>
                      )}
                      {hasVitalTrend(vitalSigns) ? (
                        <Disclosure label="Evolução dos sinais vitais">
                          {(expanded) => (
                            <OverviewTrends
                              groups={
                                expanded
                                  ? buildVitalChartGroups(vitalSigns, {
                                      birthDate: patient.dateOfBirth,
                                    })
                                  : []
                              }
                              patientId={patient.id}
                              {...(encounterSummaries ? { consultations: encounterSummaries } : {})}
                            />
                          )}
                        </Disclosure>
                      ) : null}
                      <Disclosure
                        label={
                          canWrite
                            ? "Registrar sinais vitais e ver histórico"
                            : "Ver histórico de sinais vitais"
                        }
                      >
                        {verified ? (
                          <VitalsPanel
                            key={contextKey}
                            consultationId={consultationId}
                            canWrite={canWrite}
                            patientId={patient.id}
                            vitalSigns={vitalSigns}
                            onSaved={refreshers.vitals}
                          />
                        ) : (
                          contextUnavailable
                        )}
                      </Disclosure>
                    </>
                  );
                }}
              </ResourceContent>
            </Panel>
          </div>
        </div>
      </div>
      <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-3">
          <section
            id="overview-safety"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader
                title="Segurança clínica"
                description="Registros ativos; ausência de registro não significa ausência da condição."
              />
              <ResourceContent
                query={safety}
                errorMessage="Segurança clínica indisponível. Não prescreva até recarregar."
              >
                {({ entries, reviews }) => (
                  <>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {safetySections.map(({ category, title }) => (
                        <section
                          key={category}
                          className="min-w-0 rounded-md border border-clinical-border p-2.5"
                        >
                          <h3
                            className={`mb-2 text-sm font-medium ${category === "allergy" || category === "alert" ? "text-clinical-danger-ink" : "text-clinical-text"}`}
                          >
                            {title}
                          </h3>
                          {reviews
                            .filter((review) => review.category === category)
                            .map((review) => (
                              <p key={review.category} className="text-sm">
                                {reviewPresentation(review).status}
                              </p>
                            ))}
                          <PreviewList
                            rows={entries
                              .filter(
                                (entry) => entry.category === category && entry.status === "active",
                              )
                              .map((entry) => ({
                                id: entry.id,
                                title: entry.label,
                                detail: entry.details,
                              }))}
                            empty="Nenhum registro ativo."
                            limit={
                              category === "allergy" || category === "alert"
                                ? Number.POSITIVE_INFINITY
                                : 3
                            }
                          />
                        </section>
                      ))}
                    </div>
                    <Disclosure
                      label={
                        canWrite ? "Gerenciar segurança e histórico" : "Ver histórico de segurança"
                      }
                    >
                      <SafetyEntriesPanel
                        canWrite={canWrite}
                        patientId={patient.id}
                        entries={entries}
                        reviews={reviews}
                        onSaved={refreshers.safety}
                      />
                    </Disclosure>
                  </>
                )}
              </ResourceContent>
            </Panel>
          </section>
          <div
            id="overview-labs"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader
                title="Resultados laboratoriais"
                description="Resultados mais recentes por analito e unidade; histórico completo disponível abaixo."
                action={tabAction("exames", "Ir para exames", "patient-lab-results")}
              />
              {longitudinal.data?.labs.some((lab) => lab.pendingConflict) && (
                <output>
                  Há exames com versões divergentes. Esses analitos não têm resultado atual
                  confirmado. Confira o histórico em Exames e Revisões.
                </output>
              )}
              <ResourceContent query={longitudinal}>
                {({ labs }) => (
                  <PreviewList
                    rows={latestMeasurements(labs).map((lab) => ({
                      id: lab.id,
                      title: labAnalyteLabel(lab.analyte),
                      value: labValueLabel(lab.value, lab.unit),
                      date: labCollectionDateLabel(lab.measuredAt),
                      ...(lab.ocrSource?.referenceRange
                        ? { detail: `Ref.: ${lab.ocrSource.referenceRange}` }
                        : {}),
                    }))}
                    empty={
                      labs.some((lab) => lab.pendingConflict)
                        ? "Nenhum resultado atual confirmado para exibir."
                        : "Nenhum resultado registrado."
                    }
                    limit={6}
                  />
                )}
              </ResourceContent>
              {longitudinal.isSuccess && hasLabTrend(longitudinal.data.labs) ? (
                <Disclosure label="Evolução dos exames laboratoriais">
                  {(expanded) => (
                    <OverviewTrends
                      groups={expanded ? buildLabChartGroups(longitudinal.data.labs) : []}
                      patientId={patient.id}
                      {...(encounterSummaries ? { consultations: encounterSummaries } : {})}
                    />
                  )}
                </Disclosure>
              ) : null}
              <Disclosure
                label={canWrite ? "Gerenciar exames laboratoriais" : "Ver histórico laboratorial"}
              >
                {verified ? (
                  <LabsPanel
                    key={contextKey}
                    consultationId={consultationId}
                    allowOcr={
                      encounterContext.kind !== "active" ||
                      consultationAllowsAi(encounterContext.encounter.aiPreference)
                    }
                    patientId={patient.id}
                    canWrite={canWrite}
                    onSaved={refreshers.longitudinal}
                  />
                ) : (
                  contextUnavailable
                )}
              </Disclosure>
              <div className="mt-3 border-t border-clinical-border pt-2">
                <h3 className="mb-2 text-sm font-medium">
                  Escores clínicos aceitos
                  {longitudinal.isSuccess ? ` (${longitudinal.data.acceptedScores.length})` : ""}
                </h3>
                {longitudinal.isSuccess && !longitudinal.data.acceptedScores.length ? (
                  <Muted>Nenhum escore clínico aceito.</Muted>
                ) : (
                  <ResourceContent query={longitudinal}>
                    {({ acceptedScores }) => (
                      <PreviewList
                        rows={acceptedScores
                          .toSorted((a, b) => Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt))
                          .map((score) => ({
                            id: score.scoreId,
                            title: score.calculatorName,
                            detail: `${score.scoreDisplay} · ${score.category}`,
                            date: formatDateTime(score.acceptedAt),
                          }))}
                        empty="Nenhum escore clínico aceito."
                      />
                    )}
                  </ResourceContent>
                )}
              </div>
            </Panel>
          </div>
        </div>
        <div className="grid min-w-0 gap-3">
          <div
            id="overview-history"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader
                title="Últimos atendimentos"
                action={tabAction("linha", "Histórico completo")}
              />
              <ResourceContent query={consultations}>
                {({ consultations: items }) => (
                  <PreviewList
                    rows={items
                      .toSorted(
                        (a, b) =>
                          Number(b.status === "in_progress") - Number(a.status === "in_progress") ||
                          Date.parse(b.consultationDate) - Date.parse(a.consultationDate) ||
                          Date.parse(b.startedAt) - Date.parse(a.startedAt),
                      )
                      .map((item) => ({
                        id: item.id,
                        title: item.title || "Atendimento",
                        detail:
                          item.status === "in_progress"
                            ? "Em andamento"
                            : item.modality === "telemedicine"
                              ? "Teleconsulta concluída"
                              : "Concluído",
                        date: formatDate(item.consultationDate),
                        action: recordLink(
                          item.id,
                          item.status === "in_progress" && canWrite
                            ? "Retomar atendimento"
                            : "Abrir atendimento",
                        ),
                      }))}
                    empty="Nenhum atendimento registrado."
                    limit={3}
                  />
                )}
              </ResourceContent>
            </Panel>
          </div>
          <div
            id="overview-documents"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader
                title="Documentos e arquivos"
                description="Registros emitidos e arquivos arquivados; prescrições não confirmam uso atual."
              />
              <div className="divide-y divide-clinical-border">
                <DocumentPreviewGroup
                  title="Exames solicitados"
                  query={exams}
                  action={tabAction("exames", "Ver solicitações", "exam-requests-history")}
                  empty="Nenhuma solicitação registrada."
                  rows={({ examRequests }) =>
                    examRequests
                      .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
                      .map((item) => ({
                        id: item.id,
                        title: item.requestedExams.join(", "),
                        date: formatDateTime(item.createdAt),
                        action: printLink("exam-requests", item.id, item.requestedExams.join(", ")),
                      }))
                  }
                />
                <DocumentPreviewGroup
                  title="Receitas"
                  query={prescriptions}
                  action={tabAction("receitas", "Ver receitas", "prescriptions-history")}
                  empty="Nenhuma receita emitida."
                  rows={({ prescriptions: items }) =>
                    items
                      .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
                      .map((item) => ({
                        id: item.id,
                        title: item.medications.map((med) => med.medicationName).join(", "),
                        date: formatDateTime(item.createdAt),
                        action: printLink(
                          "prescriptions",
                          item.id,
                          item.medications.map((med) => med.medicationName).join(", "),
                        ),
                      }))
                  }
                />
                <DocumentPreviewGroup
                  title="Atestados"
                  query={certificates}
                  action={tabAction("atestados", "Ver atestados", "certificates-history")}
                  empty="Nenhum atestado emitido."
                  rows={({ medicalCertificates: items }) =>
                    items
                      .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
                      .map((item) => ({
                        id: item.id,
                        title: certificateLabel(item.certificateType),
                        date: formatDateTime(item.createdAt),
                        action: printLink(
                          "certificates",
                          item.id,
                          certificateLabel(item.certificateType),
                        ),
                      }))
                  }
                />
                <DocumentPreviewGroup
                  title="Laudos e arquivos"
                  query={documents}
                  action={tabAction("exames", "Ver arquivos", "patient-documents-history")}
                  empty="Nenhum arquivo registrado."
                  limit={4}
                  rows={({ patientDocuments }) =>
                    patientDocuments
                      .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
                      .map((item) => ({
                        id: item.id,
                        title: item.title,
                        detail: item.signedPdf
                          ? "Assinatura ICP-Brasil validada"
                          : item.documentType === "consultation_audio"
                            ? "Gravação arquivada"
                            : item.fileName,
                        date: formatDateTime(item.createdAt),
                        action: (
                          <a
                            href={
                              getActiveApiBaseUrl() +
                              "/api/patient-documents/" +
                              encodeURIComponent(item.id) +
                              "/file"
                            }
                            download={item.fileName}
                            className="inline-flex min-h-8 items-center gap-1 rounded-sm text-xs font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                          >
                            <Download size={13} aria-hidden="true" />
                            Baixar arquivo<span className="sr-only">: {item.title}</span>
                          </a>
                        ),
                      }))
                  }
                />
              </div>
            </Panel>
          </div>
          <div
            id="overview-registration"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader
                title="Cadastro"
                action={tabAction("cadastro", canWrite ? "Editar cadastro" : "Ver cadastro")}
              />
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                {(
                  [
                    ["Telefone", patient.phone],
                    ["E-mail", patient.email],
                    ["Endereço", patient.address],
                  ] as const
                ).map(([label, value]) => (
                  <div
                    key={label}
                    className={label === "Endereço" ? "min-w-0 sm:col-span-2" : "min-w-0"}
                  >
                    <dt className="text-xs text-clinical-muted">{label}</dt>
                    <dd className="break-words [overflow-wrap:anywhere]">
                      {value || "Não informado"}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="mt-3 border-t border-clinical-border pt-3">
                <h3 className="mb-1 text-xs font-medium text-clinical-muted">Grupos</h3>
                <ResourceContent query={groups}>
                  {({ groups: items }) => (
                    <Muted>
                      {items
                        .filter((group) => group.patientIds.includes(patient.id))
                        .map((group) => group.name)
                        .join(" · ") || "Nenhum grupo"}
                    </Muted>
                  )}
                </ResourceContent>
              </div>
              <div className="mt-3">
                <h3 className="mb-1 text-xs font-medium text-clinical-muted">Como conheceu</h3>
                <ResourceContent query={profile}>
                  {({ profile: data }) => (
                    <Muted>
                      {[data.acquisitionChannel, data.acquisitionDetails]
                        .filter(Boolean)
                        .join(" · ") || "Não informado"}
                    </Muted>
                  )}
                </ResourceContent>
              </div>
            </Panel>
          </div>
        </div>
      </div>
      {canWrite && creatingPending ? (
        <NewPending patient={patient} onClose={() => setCreatingPending(false)} />
      ) : null}
    </div>
  );
}
