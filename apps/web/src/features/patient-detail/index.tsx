import { Skeleton } from "@medsuite/ui";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import { ActivityIcon, Panel } from "../../components/ui/primitives";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  clinicalApi,
  getSession,
  getClinicalSummary,
  getPatient,
  listCertificates,
  listConsultations,
  listExamRequests,
  listPatientDocuments,
  listPatientSafetyEntries,
  listPrescriptions,
  listVitalSigns,
  queryKeys,
  startConsultation,
} from "../../lib/api";
import { CertificatePanel } from "./certificate-panel";
import { ClinicalSummaryPanel } from "./clinical-summary-panel";
import { EncounterWorkspace, type EncounterCalculatorActions } from "./encounter-workspace";
import { ExamRequestPanel } from "./exam-request-panel";
import { LabsPanel } from "./labs-panel";
import { RecordList } from "./record-list";
import { formatDateTime } from "./helpers";
import { OmniDialog } from "./omni-dialog";
import { PatientEditPanel } from "./patient-edit-panel";
import { PatientExtendedPanel } from "./patient-extended-panel";
import { PatientHeader } from "./patient-header";
import { PrescriptionPanel } from "./prescription-panel";
import { PatientRevisionPanel } from "./revision-panel";
import { SafetyEntriesPanel } from "./safety-panel";
import { TimelinePanel } from "./timeline-panel";
import type { Tab } from "./types";
import { VitalsPanel } from "./vitals-panel";

const patientTabs: Array<{ id: Tab; label: string }> = [
  { id: "resumo", label: "Resumo" },
  { id: "linha", label: "Linha do tempo" },
  { id: "consulta", label: "Consulta" },
  { id: "receitas", label: "Receitas" },
  { id: "exames", label: "Exames" },
  { id: "atestados", label: "Atestados" },
  { id: "revisoes", label: "Revisões" },
  { id: "cadastro", label: "Cadastro" },
];

export function PatientDetailPage({ patientId, tab }: { patientId: string; tab: Tab }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.searchStr });
  const encounterSearch = new URLSearchParams(search);
  const tabPanelRef = useRef<HTMLDivElement>(null);
  const [omniOpen, setOmniOpen] = useState(false);
  const calculatorActions = useRef<EncounterCalculatorActions>(null);
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const role = session.data?.user?.role ?? "viewer";
  const canWrite = roleHasPermission(role, "clinical:write");
  const canExport = canWrite && roleHasPermission(role, "records:read");
  const timelineVisible = tab === "linha";
  const encounterVisible = tab === "consulta";
  const selectTab = useCallback(
    (nextTab: Tab) =>
      navigate({
        to: "/patients/$patientId",
        params: { patientId },
        search: { tab: nextTab },
        replace: true,
      }),
    [navigate, patientId],
  );
  const openPrescriptions = useCallback(async () => {
    await selectTab("receitas");
    const panel = tabPanelRef.current;
    if (!panel) return;
    panel.focus({ preventScroll: true });
    if (window.matchMedia("(width < 64rem)").matches) {
      const headerHeight = document.getElementById("app-header")?.offsetHeight ?? 0;
      window.scrollBy({ top: panel.getBoundingClientRect().top - headerHeight - 12 });
    } else {
      window.scrollTo({ top: 0 });
    }
  }, [selectTab]);
  const selectTabFromKeyboard = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, currentTab: Tab) => {
      const currentIndex = patientTabs.findIndex((item) => item.id === currentTab);
      const targetIndex =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? patientTabs.length - 1
            : event.key === "ArrowRight"
              ? (currentIndex + 1) % patientTabs.length
              : event.key === "ArrowLeft"
                ? (currentIndex - 1 + patientTabs.length) % patientTabs.length
                : null;
      if (targetIndex === null) {
        return;
      }
      event.preventDefault();
      const next = patientTabs[targetIndex];
      if (!next) {
        return;
      }
      void selectTab(next.id);
      window.requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`#tab-${next.id}`)?.focus(),
      );
    },
    [selectTab],
  );
  const patientQuery = useQuery({
    queryKey: queryKeys.patient(patientId),
    queryFn: () => getPatient(patientId),
  });
  const longitudinalQuery = useQuery({
    queryKey: queryKeys.patientLongitudinal(patientId),
    queryFn: () => clinicalApi.getPatientLongitudinalContext(patientId),
    enabled: tab === "resumo" || timelineVisible || tab === "revisoes",
  });
  const clinicalSummaryQuery = useQuery({
    queryKey: queryKeys.clinicalSummary(patientId),
    queryFn: () => getClinicalSummary(patientId),
    enabled: tab === "resumo",
  });
  const patientSafetyQuery = useQuery({
    queryKey: queryKeys.patientSafety(patientId),
    queryFn: () => listPatientSafetyEntries(patientId),
  });
  const vitalSignsQuery = useQuery({
    queryKey: queryKeys.vitalSigns(patientId),
    queryFn: () => listVitalSigns(patientId),
    enabled: tab === "resumo" || timelineVisible || encounterVisible,
  });
  const consultationsQuery = useQuery({
    queryKey: queryKeys.consultations(patientId),
    queryFn: () => listConsultations(patientId),
  });
  const prescriptionsQuery = useQuery({
    queryKey: queryKeys.prescriptions(patientId),
    queryFn: () => listPrescriptions(patientId),
    enabled: timelineVisible || encounterVisible || tab === "receitas" || tab === "revisoes",
  });
  const examsQuery = useQuery({
    queryKey: queryKeys.examRequests(patientId),
    queryFn: () => listExamRequests(patientId),
    enabled: timelineVisible || encounterVisible || tab === "exames" || tab === "revisoes",
  });
  const documentsQuery = useQuery({
    queryKey: queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    enabled: timelineVisible || encounterVisible || tab === "exames",
  });
  const certificatesQuery = useQuery({
    queryKey: queryKeys.certificates(patientId),
    queryFn: () => listCertificates(patientId),
    enabled: timelineVisible || encounterVisible || tab === "atestados" || tab === "revisoes",
  });

  const refreshPatient = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.patient(patientId) }),
    [patientId, queryClient],
  );
  const refreshSummary = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.clinicalSummary(patientId) }),
    [patientId, queryClient],
  );
  const refreshSafety = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.patientSafety(patientId) }),
    [patientId, queryClient],
  );
  const refreshVitals = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.vitalSigns(patientId) }),
    [patientId, queryClient],
  );
  const refreshConsultations = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.consultations(patientId) }),
    [patientId, queryClient],
  );
  const refreshPrescriptions = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.prescriptions(patientId) }),
    [patientId, queryClient],
  );
  const refreshExamsAndDocuments = useCallback(
    async () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.examRequests(patientId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) }),
      ]).then(() => undefined),
    [patientId, queryClient],
  );
  const refreshCertificates = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.certificates(patientId) }),
    [patientId, queryClient],
  );
  const refreshLongitudinal = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.patientLabs(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.patientLongitudinal(patientId) }),
    ]);
  }, [patientId, queryClient]);
  const refreshAllClinical = useCallback(async () => {
    await Promise.all([
      refreshLongitudinal(),
      queryClient.invalidateQueries({ queryKey: queryKeys.clinicalSummary(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.patientSafety(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.vitalSigns(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.consultations(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.prescriptions(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.examRequests(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.certificates(patientId) }),
    ]);
  }, [patientId, queryClient, refreshLongitudinal]);
  const refreshOmniResources = useCallback(
    async () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.patientSafety(patientId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.vitalSigns(patientId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
        queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]).then(() => undefined),
    [patientId, queryClient],
  );
  const startEncounterMutation = useMutation({
    mutationFn: () => startConsultation({ patientId, appointmentId: null }),
    onSuccess: async () => {
      await Promise.all([
        refreshConsultations(),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
        queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
      void selectTab("consulta");
    },
  });

  const patient = patientQuery.data?.patient;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.shiftKey) return;
      if (canWrite && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        document.dispatchEvent(new CustomEvent("pep-save-consultation"));
      }
      if (canWrite && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOmniOpen(true);
      }
      if (event.altKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void selectTab("consulta");
      }
      if (event.altKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        void selectTab("receitas");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [canWrite, selectTab]);

  if (patientQuery.isPending) {
    return (
      <Panel>
        <output className="sr-only">Carregando prontuário...</output>
        <div className="grid gap-3">
          <Skeleton className="h-6 w-1/2 max-w-64" />
          <Skeleton className="h-4 w-1/3 max-w-40" />
          <Skeleton className="h-9 w-full" />
        </div>
      </Panel>
    );
  }

  if (patientQuery.isError || !patient) {
    const notFound = getErrorStatus(patientQuery.error) === 404;
    return (
      <DataState
        kind="error"
        message={
          notFound
            ? "Paciente não encontrado."
            : "Não foi possível carregar o prontuário. Os dados não foram apresentados como vazios."
        }
        onRetry={() => patientQuery.refetch()}
      />
    );
  }

  const consultations = consultationsQuery.data?.consultations ?? [];
  const prescriptions = prescriptionsQuery.data?.prescriptions ?? [];
  const examRequests = examsQuery.data?.examRequests ?? [];
  const patientDocuments = documentsQuery.data?.patientDocuments ?? [];
  const certificates = certificatesQuery.data?.medicalCertificates ?? [];
  const vitalSigns = vitalSignsQuery.data?.vitalSigns ?? [];
  const patientSafetyEntries = patientSafetyQuery.data?.entries ?? [];
  const safetyState = patientSafetyQuery.isError
    ? "error"
    : patientSafetyQuery.isPending
      ? "loading"
      : "ready";
  const supportingQueries = [
    vitalSignsQuery,
    prescriptionsQuery,
    examsQuery,
    documentsQuery,
    certificatesQuery,
  ];
  const recordsState = supportingQueries.some((query) => query.isError)
    ? "error"
    : supportingQueries.some((query) => query.isPending)
      ? "loading"
      : "ready";
  const activeEncounter =
    consultations.find((consultation) => consultation.status === "in_progress") ?? null;

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 md:gap-3">
      <PatientHeader
        canWrite={canWrite}
        canExport={canExport}
        patient={patient}
        safetyEntries={patientSafetyEntries}
        safetyState={safetyState}
        onOpenPrescriptions={openPrescriptions}
        onAttend={() => startEncounterMutation.mutate()}
        attendPending={startEncounterMutation.isPending}
        hasActiveEncounter={Boolean(activeEncounter)}
        canScheduleFirstConsultation={consultationsQuery.isSuccess && !consultations.length}
        onSafetySaved={refreshSafety}
        onOpenOmni={() => setOmniOpen(true)}
      />
      <div
        className="no-print flex gap-1 overflow-x-auto border-b border-clinical-border"
        role="tablist"
        aria-label="Seções do prontuário"
      >
        {patientTabs.map(({ id, label }) => (
          <button
            key={id}
            id={`tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls="patient-tab-panel"
            tabIndex={tab === id ? 0 : -1}
            className={[
              "min-h-9 shrink-0 whitespace-nowrap border-b-2 px-2.5 py-1.5 text-xs font-medium transition-[color,border-color] duration-[var(--motion-duration-fast)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary md:text-[13px]",
              tab === id
                ? "border-clinical-primary font-semibold text-clinical-text"
                : "border-transparent text-clinical-muted hover:text-clinical-text",
            ].join(" ")}
            onClick={() => void selectTab(id)}
            onKeyDown={(event) => selectTabFromKeyboard(event, id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        ref={tabPanelRef}
        id="patient-tab-panel"
        className={tab === "receitas" ? "max-lg:min-h-[calc(100dvh-5rem)]" : undefined}
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
        tabIndex={0}
      >
        {tab === "resumo" ? (
          <div className="grid gap-4 xl:grid-cols-[1.1fr_0.9fr]">
            {clinicalSummaryQuery.isError ? (
              <DataState
                kind="error"
                message="Não foi possível carregar o resumo clínico."
                onRetry={() => clinicalSummaryQuery.refetch()}
              />
            ) : clinicalSummaryQuery.isPending ? (
              <DataState kind="loading" message="Carregando resumo clínico..." />
            ) : (
              <ClinicalSummaryPanel
                canWrite={canWrite}
                patientId={patientId}
                summary={clinicalSummaryQuery.data.clinicalSummary}
                onSaved={refreshSummary}
              />
            )}
            {vitalSignsQuery.isError ? (
              <DataState
                kind="error"
                message="Não foi possível carregar os sinais vitais."
                onRetry={() => vitalSignsQuery.refetch()}
              />
            ) : vitalSignsQuery.isPending ? (
              <DataState kind="loading" message="Carregando sinais vitais..." />
            ) : (
              <VitalsPanel
                canWrite={canWrite}
                patientId={patientId}
                vitalSigns={vitalSigns}
                onSaved={refreshVitals}
              />
            )}
            {patientSafetyQuery.isError ? (
              <DataState
                kind="error"
                message="Segurança clínica indisponível. Não prescreva até recarregar."
                onRetry={() => patientSafetyQuery.refetch()}
              />
            ) : patientSafetyQuery.isPending ? (
              <DataState kind="loading" message="Carregando segurança clínica..." />
            ) : (
              <SafetyEntriesPanel
                canWrite={canWrite}
                patientId={patientId}
                entries={patientSafetyEntries}
                onSaved={refreshSafety}
              />
            )}
            <LabsPanel patientId={patientId} canWrite={canWrite} onSaved={refreshLongitudinal} />
            {longitudinalQuery.isError ? (
              <DataState
                kind="error"
                message="Não foi possível carregar os escores aceitos."
                onRetry={() => longitudinalQuery.refetch()}
              />
            ) : longitudinalQuery.isPending ? (
              <DataState kind="loading" message="Carregando escores aceitos…" />
            ) : (
              <Panel>
                <RecordList
                  title="Escores clínicos aceitos"
                  empty="Nenhum escore clínico aceito."
                  items={longitudinalQuery.data.acceptedScores
                    .toSorted((a, b) => Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt))
                    .map((score) => ({
                      id: score.scoreId,
                      title: score.calculatorName,
                      subtitle: formatDateTime(score.acceptedAt),
                      body: (
                        <p>
                          {score.scoreDisplay} · {score.category}
                        </p>
                      ),
                    }))}
                />
              </Panel>
            )}
          </div>
        ) : null}
        {tab === "linha" ? (
          consultationsQuery.isError || recordsState === "error" || longitudinalQuery.isError ? (
            <DataState
              kind="error"
              message="Parte da linha do tempo não pôde ser carregada. Nenhum histórico foi ocultado como vazio."
              onRetry={() => refreshAllClinical()}
            />
          ) : consultationsQuery.isPending ||
            recordsState === "loading" ||
            longitudinalQuery.isPending ? (
            <DataState kind="loading" message="Carregando linha do tempo..." />
          ) : (
            <TimelinePanel
              labs={longitudinalQuery.data.labs}
              acceptedScores={longitudinalQuery.data.acceptedScores}
              consultations={consultations}
              prescriptions={prescriptions}
              examRequests={examRequests}
              patientDocuments={patientDocuments}
              certificates={certificates}
            />
          )
        ) : null}
        {tab === "consulta" ? (
          consultationsQuery.isError ? (
            <DataState
              kind="error"
              message="Não foi possível carregar os atendimentos deste paciente."
              onRetry={() => consultationsQuery.refetch()}
            />
          ) : consultationsQuery.isPending ? (
            <DataState kind="loading" message="Carregando atendimento..." />
          ) : (
            <EncounterWorkspace
              calculatorActionsRef={calculatorActions}
              encounterId={encounterSearch.get("encounterId")}
              suggestTranscription={encounterSearch.get("capture") === "1"}
              reviewOnOpen={encounterSearch.get("review") === "1"}
              informationOnOpen={encounterSearch.get("info") === "1"}
              canWrite={canWrite}
              patient={patient}
              consultations={consultations}
              vitalSigns={vitalSigns}
              prescriptions={prescriptions}
              examRequests={examRequests}
              patientDocuments={patientDocuments}
              certificates={certificates}
              safetyEntries={patientSafetyEntries}
              safetyState={safetyState}
              onRetrySafety={() => void patientSafetyQuery.refetch()}
              recordsState={recordsState}
              onRetryRecords={() => void refreshAllClinical()}
              startPending={startEncounterMutation.isPending}
              startError={startEncounterMutation.error}
              onStart={() => startEncounterMutation.mutate()}
              refreshers={{
                consultations: refreshConsultations,
                vitals: refreshVitals,
                prescriptions: refreshPrescriptions,
                examsAndDocuments: refreshExamsAndDocuments,
                certificates: refreshCertificates,
                longitudinal: refreshLongitudinal,
              }}
            />
          )
        ) : null}
        {tab === "receitas" ? (
          prescriptionsQuery.isError || (canWrite && patientSafetyQuery.isError) ? (
            <DataState
              kind="error"
              message="Receitas bloqueadas: histórico ou segurança clínica indisponível."
              onRetry={() => Promise.all([refreshPrescriptions(), refreshSafety()])}
            />
          ) : prescriptionsQuery.isPending || (canWrite && patientSafetyQuery.isPending) ? (
            <DataState kind="loading" message="Carregando receitas e alertas..." />
          ) : (
            <PrescriptionPanel
              canWrite={canWrite}
              patient={patient}
              prescriptions={prescriptions}
              safetyEntries={patientSafetyEntries}
              onSaved={refreshPrescriptions}
              clinicalContext={{
                activeProblems: patientSafetyEntries
                  .filter((entry) => entry.category === "problem" && entry.status === "active")
                  .map((entry) => [entry.label, entry.details].filter(Boolean).join(" "))
                  .join(" "),
              }}
            />
          )
        ) : null}
        {tab === "exames" ? (
          <div className="grid gap-4">
            <LabsPanel patientId={patientId} canWrite={canWrite} onSaved={refreshLongitudinal} />
            {examsQuery.isError || documentsQuery.isError ? (
              <DataState
                kind="error"
                message="Não foi possível carregar exames ou documentos."
                onRetry={() => refreshExamsAndDocuments()}
              />
            ) : examsQuery.isPending || documentsQuery.isPending ? (
              <DataState kind="loading" message="Carregando exames e documentos..." />
            ) : (
              <ExamRequestPanel
                canWrite={canWrite}
                patient={patient}
                examRequests={examRequests}
                patientDocuments={patientDocuments}
                onSaved={refreshExamsAndDocuments}
              />
            )}
          </div>
        ) : null}
        {tab === "atestados" ? (
          certificatesQuery.isError ? (
            <DataState
              kind="error"
              message="Não foi possível carregar os atestados."
              onRetry={() => certificatesQuery.refetch()}
            />
          ) : certificatesQuery.isPending ? (
            <DataState kind="loading" message="Carregando atestados..." />
          ) : (
            <CertificatePanel
              canWrite={canWrite}
              patient={patient}
              certificates={certificates}
              onSaved={refreshCertificates}
            />
          )
        ) : null}
        {tab === "revisoes" ? (
          <PatientRevisionPanel
            patientId={patientId}
            consultations={consultations}
            prescriptions={prescriptions}
            examRequests={examRequests}
            certificates={certificates}
            safetyEntries={patientSafetyEntries}
            labs={longitudinalQuery.data?.labs ?? []}
          />
        ) : null}
        {tab === "cadastro" ? (
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
            <PatientEditPanel canWrite={canWrite} patient={patient} onSaved={refreshPatient} />
            <PatientExtendedPanel patient={patient} canWrite={canWrite} />
          </div>
        ) : null}
      </div>
      {canWrite && omniOpen ? (
        <OmniDialog
          key={activeEncounter?.id ?? "outside-encounter"}
          patient={patient}
          consultationId={activeEncounter?.id ?? null}
          {...(tab === "consulta" &&
            activeEncounter && {
              onCalculate: async (calculatorId: string, signal: AbortSignal) => {
                if (!calculatorActions.current) throw new Error("Abra a evolução do atendimento.");
                return calculatorActions.current.calculate(calculatorId, signal);
              },
            })}
          onClose={() => setOmniOpen(false)}
          onCommitted={refreshOmniResources}
        />
      ) : null}
    </div>
  );
}

function DataState({
  kind,
  message,
  onRetry,
}: {
  kind: "loading" | "error";
  message: string;
  onRetry?: () => void | Promise<unknown>;
}) {
  if (kind === "loading") {
    return (
      <output className="flex items-center gap-2.5 rounded-md border border-clinical-border bg-clinical-surface p-4 text-sm text-clinical-muted">
        <ActivityIcon kind="load" size={22} />
        <span>{message}</span>
      </output>
    );
  }
  return (
    <div
      className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-4 text-sm text-clinical-danger-ink"
      role="alert"
    >
      <p>{message}</p>
      {onRetry ? (
        <button className="mt-2 font-medium underline" type="button" onClick={() => void onRetry()}>
          Tentar novamente
        </button>
      ) : null}
    </div>
  );
}

function getErrorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("status" in error)) {
    return undefined;
  }
  const status = Reflect.get(error, "status");
  return typeof status === "number" ? status : undefined;
}
