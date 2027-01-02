import { chartEncounterKey, type ChartEncounter } from "@pluma/client-runtime/chart-encounter";
import {
  labAnalyteLabel,
  labCollectionDateLabel,
  labValueLabel,
} from "@pluma/client-runtime/lab-review";
import { reviewPresentation } from "@pluma/client-runtime/safety-review";
import {
  formatScoreClinicalReviewSnapshot,
  formatScoreUnitLabel,
  resolveScoreTraceView,
} from "@pluma/contracts/medcalc/score-trace";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ArrowRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { PanelSkeleton } from "../../components/page-skeleton";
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
import { NewPending } from "../pending/new-pending";
import { localCalendarDay, calendarDayWindow } from "@pluma/shared/agenda-calendar";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import { ClinicalSummaryPanel } from "./clinical-summary-panel";
import { formatDate, formatDateTime } from "./helpers";
import { SafetyEntriesPanel } from "./safety-panel";
import type { Patient, Tab } from "./types";
import { VitalsPanel } from "./vitals-panel";
import { OverviewAiSummary } from "./overview-ai-summary";
import { buildVitalChartGroups, hasVitalTrend } from "@pluma/client-runtime/clinical-trends";
import { OverviewTrends } from "./overview-trends";
import { latestMeasurements, latestVitalValues, vitalSummarySourceVersion } from "./overview-data";
import { ReturnRequestsPanel } from "../returns/return-requests-panel";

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
  if (query.isPending) return <PanelSkeleton rows={3} />;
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
  moreLabel = "registros",
}: {
  rows: PreviewRow[];
  empty: string;
  limit?: number;
  moreLabel?: string;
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
          Mostrar mais {moreLabel} ({rows.length - visibleLimit})
        </Button>
      ) : null}
      {visibleLimit > limit && rows.length > limit ? (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setVisibleLimit(limit)}>
          Mostrar menos {moreLabel}
        </Button>
      ) : null}
    </>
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
      className="inline-flex min-h-10 items-center gap-1 rounded-sm px-1 text-xs font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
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
      className="inline-flex min-h-10 items-center rounded-sm px-2 text-xs font-medium text-clinical-primary hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
    >
      {label}
    </Link>
  );
  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid min-w-0 items-start gap-3 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-3">
          <div
            id="overview-summary"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader title="Resumo clínico" />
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
                        compact
                      />
                      {data.allergies.trim() || data.currentMedications.trim() ? (
                        <Disclosure label="Alergias e medicamentos descritos no resumo">
                          <div className="grid gap-3">
                            <SummaryText
                              title="Alergias descritas no resumo"
                              value={data.allergies}
                            />
                            <SummaryText
                              title="Medicamentos descritos no resumo"
                              value={data.currentMedications}
                            />
                            <Muted>
                              A lista estruturada em Segurança clínica é a fonte de alergias e
                              medicamentos.
                            </Muted>
                          </div>
                        </Disclosure>
                      ) : null}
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
                      moreLabel="agendamentos"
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
                      moreLabel="pendências"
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
                      moreLabel="metas"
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
                  const singleTakenAt =
                    values.length > 1 && values.every((item) => item.takenAt === values[0]?.takenAt)
                      ? values[0]?.takenAt
                      : null;
                  return (
                    <>
                      {latest ? (
                        <>
                          <Muted>
                            {singleTakenAt
                              ? `Último valor de cada parâmetro, aferido em ${formatDateTime(singleTakenAt)}.`
                              : "Último valor de cada parâmetro, com sua data de aferição."}
                          </Muted>
                          {values.length ? (
                            <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                              {values.map(({ label, values: readings, takenAt }) => (
                                <div
                                  key={label}
                                  className="min-w-0 rounded-md bg-clinical-surface-subtle p-2"
                                >
                                  <dt className="text-xs text-clinical-muted">{label}</dt>
                                  <dd className="mt-1 text-sm font-medium tabular-nums">
                                    <span className="whitespace-nowrap">
                                      {readings.join(" · ")}
                                    </span>
                                    {readings.length > 1 ? (
                                      <span className="block text-xs font-normal text-clinical-muted">
                                        Registros no mesmo horário
                                      </span>
                                    ) : null}
                                  </dd>
                                  {singleTakenAt ? null : (
                                    <dd className="mt-0.5 text-[11px] tabular-nums text-clinical-muted">
                                      {formatDateTime(takenAt)}
                                    </dd>
                                  )}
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
                            embedded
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
                {({ entries, reviews }) => {
                  const needsReview = reviews.filter((review) => review.state === "needs_review");
                  const bothNeedReview = needsReview.length > 1;
                  return (
                    <>
                      {bothNeedReview ? (
                        <p
                          role="alert"
                          className="mb-2 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-2.5 text-sm text-clinical-warning-ink"
                        >
                          Alergias e medicamentos: relato ou lista alterados; conciliação necessária
                          antes de prescrever, em “Editar segurança” abaixo.
                        </p>
                      ) : null}
                      <div className="divide-y divide-clinical-border">
                        {safetySections.map(({ category, title }) => {
                          const active = entries.filter(
                            (entry) => entry.category === category && entry.status === "active",
                          );
                          const categoryReviews = reviews.filter(
                            (review) => review.category === category,
                          );
                          return (
                            <section key={category} className="min-w-0 py-2.5 first:pt-0 last:pb-0">
                              <h3
                                className={`mb-2 text-sm font-medium ${category === "allergy" || category === "alert" ? "text-clinical-danger-ink" : "text-clinical-text"}`}
                              >
                                {title}
                              </h3>
                              {categoryReviews
                                .filter(
                                  (review) => !(bothNeedReview && review.state === "needs_review"),
                                )
                                .map((review) => (
                                  <p key={review.category} className="text-sm">
                                    {reviewPresentation(review).status}
                                  </p>
                                ))}
                              {active.length || !categoryReviews.length ? (
                                <PreviewList
                                  rows={active.map((entry) => ({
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
                              ) : null}
                            </section>
                          );
                        })}
                      </div>
                      <Disclosure
                        label={canWrite ? "Editar segurança" : "Ver histórico de segurança"}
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
                  );
                }}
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
                action={tabAction("exames", "Ir para exames", "patient-lab-results")}
              />
              {longitudinal.data?.labs.some((lab) => lab.pendingConflict) && (
                <output className="mb-2 block text-sm text-clinical-warning-ink">
                  Há exames com versões divergentes. Esses analitos não têm resultado atual
                  confirmado. Confira o histórico em Exames e Revisões.
                </output>
              )}
              <ResourceContent query={longitudinal}>
                {({ labs, acceptedScores }) => {
                  const latest = latestMeasurements(labs).toSorted(
                    (a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt),
                  )[0];
                  return (
                    <>
                      {latest ? (
                        <p className="text-sm text-clinical-text">
                          <span className="font-medium">{labAnalyteLabel(latest.analyte)}</span>{" "}
                          <span className="font-semibold tabular-nums">
                            {labValueLabel(latest.value, latest.unit)}
                          </span>{" "}
                          <span className="text-xs tabular-nums text-clinical-muted">
                            {labCollectionDateLabel(latest.measuredAt)}
                            {latest.ocrSource?.referenceRange
                              ? ` · Ref.: ${latest.ocrSource.referenceRange}`
                              : ""}
                          </span>
                        </p>
                      ) : (
                        <Muted>
                          {labs.some((lab) => lab.pendingConflict)
                            ? "Nenhum resultado atual confirmado para exibir."
                            : "Nenhum resultado registrado."}
                        </Muted>
                      )}
                      <Muted>
                        {labs.length
                          ? `${labs.length} ${labs.length === 1 ? "resultado registrado" : "resultados registrados"}; histórico, evolução e registro ficam em Exames.`
                          : "Histórico, evolução e registro ficam em Exames."}
                      </Muted>
                      {acceptedScores.length ? (
                        <Disclosure label={`Escores clínicos aceitos (${acceptedScores.length})`}>
                          <PreviewList
                            rows={acceptedScores
                              .toSorted(
                                (a, b) => Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt),
                              )
                              .map((score) => {
                                const view = resolveScoreTraceView(score);
                                const provenance =
                                  view.kind === "recorded"
                                    ? `Variante ${view.trace.variantId} · v${view.trace.clinicalVersion} · ${formatScoreUnitLabel(view.trace.result.unit)} · ${formatScoreClinicalReviewSnapshot(view.trace.clinicalReview)}`
                                    : "Traço histórico não registrado · aprovação clínica à época não registrada";
                                return {
                                  id: score.scoreId,
                                  title: score.calculatorName,
                                  detail: `${score.scoreDisplay} · ${score.category} · ${provenance}`,
                                  date: formatDateTime(score.acceptedAt),
                                };
                              })}
                            empty="Nenhum escore clínico aceito."
                            moreLabel="escores"
                          />
                        </Disclosure>
                      ) : (
                        <Muted>Nenhum escore clínico aceito.</Muted>
                      )}
                    </>
                  );
                }}
              </ResourceContent>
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
                    moreLabel="atendimentos"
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
              <SectionHeader title="Documentos e cadastro" />
              <ul className="divide-y divide-clinical-border">
                {(
                  [
                    [
                      "Exames solicitados",
                      "exames",
                      "exam-requests-history",
                      exams.data?.examRequests.length,
                      "Ver exames",
                    ],
                    [
                      "Receitas",
                      "receitas",
                      "prescriptions-history",
                      prescriptions.data?.prescriptions.length,
                      "Ver receitas",
                    ],
                    [
                      "Atestados",
                      "atestados",
                      "certificates-history",
                      certificates.data?.medicalCertificates.length,
                      "Ver atestados",
                    ],
                    [
                      "Laudos e arquivos",
                      "exames",
                      "patient-documents-history",
                      documents.data?.patientDocuments.length,
                      "Ver arquivos",
                    ],
                    [
                      "Cadastro",
                      "cadastro",
                      "",
                      undefined,
                      canWrite ? "Editar cadastro" : "Ver cadastro",
                    ],
                  ] as const
                ).map(([label, tab, hash, count, actionLabel]) => (
                  <li key={label} className="flex items-center justify-between gap-2 py-1">
                    <span className="text-sm text-clinical-text">
                      {label}
                      {count !== undefined ? (
                        <span className="ml-1.5 text-xs tabular-nums text-clinical-muted">
                          ({count})
                        </span>
                      ) : null}
                    </span>
                    {tabAction(tab, actionLabel, hash)}
                  </li>
                ))}
              </ul>
              <Muted>Prescrições não confirmam uso atual.</Muted>
            </Panel>
          </div>
          <div
            id="overview-returns"
            tabIndex={-1}
            className="min-w-0 scroll-mt-36 rounded-card focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <Panel>
              <SectionHeader title="Retornos solicitados" />
              <ReturnRequestsPanel
                patientId={patient.id}
                patientName={patient.fullName}
                consultationId={
                  encounterContext.kind === "active" ? encounterContext.encounter.id : null
                }
                canWrite={canWrite}
                compact
              />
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
