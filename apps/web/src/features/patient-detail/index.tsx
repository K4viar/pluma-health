import {
  classifyHandoverResource,
  resolveDocumentHandover,
} from "@pluma/client-runtime/document-handover";
import {
  assertChartSnapshotCurrent,
  chartEncounterKey,
  resolveChartEncounter,
  requirePatientChartList,
} from "@pluma/client-runtime/chart-encounter";
import { getAccessEpoch, useAccessScope } from "../../lib/access-scope";
import { ChartCommitGuard, type ClinicalFormTarget } from "./chart-commit-guard";
import { Skeleton, SlidingIndicator } from "@pluma/ui";
import { consultationAllowsAi } from "@pluma/contracts/consultation";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { PanelSkeleton } from "../../components/page-skeleton";
import { Panel } from "../../components/ui/primitives";
import { LazySection } from "../../components/lazy-section";
import { hasOpenModal, shouldOpenQuickDialog } from "../../components/modal-discard";
import { onlineManager, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
import type { EncounterCalculatorActions } from "./encounter-workspace";
import { LabsPanel } from "./labs-panel";
import { PatientHeader } from "./patient-header";
import { PatientOverview } from "./patient-overview";
import { SectionAnchor, SectionJump } from "./section-anchor";

// Only the summary tab (demographics, safety entries, pending reviews) loads
// with the chart. Every other tab — including the Tiptap/Yjs encounter
// workspace and the Omni dialog with the calculator catalog — is its own
// chunk, preloaded on tab hover/focus so switching stays instant.
const tabLoaders = {
  linha: () => import("./timeline-panel"),
  consulta: () => import("./encounter-workspace"),
  receitas: () => import("./prescription-panel"),
  exames: () => import("./exam-request-panel"),
  atestados: () => import("./certificate-panel"),
  revisoes: () => import("./revision-panel"),
  cadastro: () => Promise.all([import("./patient-edit-panel"), import("./patient-extended-panel")]),
} as const;
const TimelinePanel = lazy(async () => ({
  default: (await tabLoaders.linha()).TimelinePanel,
}));
const EncounterWorkspace = lazy(async () => ({
  default: (await tabLoaders.consulta()).EncounterWorkspace,
}));
const PrescriptionPanel = lazy(async () => ({
  default: (await tabLoaders.receitas()).PrescriptionPanel,
}));
const ExamRequestPanel = lazy(async () => ({
  default: (await import("./exam-request-panel")).ExamRequestPanel,
}));
const CertificatePanel = lazy(async () => ({
  default: (await tabLoaders.atestados()).CertificatePanel,
}));
const PatientRevisionPanel = lazy(async () => ({
  default: (await tabLoaders.revisoes()).PatientRevisionPanel,
}));
const PatientEditPanel = lazy(async () => ({
  default: (await import("./patient-edit-panel")).PatientEditPanel,
}));
const PatientExtendedPanel = lazy(async () => ({
  default: (await import("./patient-extended-panel")).PatientExtendedPanel,
}));
const loadOmniDialog = () => import("./omni-dialog");
const OmniDialog = lazy(async () => ({
  default: (await loadOmniDialog()).OmniDialog,
}));

function preloadOmniDialog() {
  void loadOmniDialog().catch(() => {});
}

function preloadPatientTab(tab: Tab) {
  if (tab !== "resumo") void tabLoaders[tab]().catch(() => {});
}
import type { Tab } from "./types";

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

const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);
const isOnline = () => onlineManager.isOnline();

export function PatientDetailPage({ patientId, tab }: { patientId: string; tab: Tab }) {
  const access = useAccessScope();
  const online = useSyncExternalStore(subscribeOnline, isOnline, isOnline);
  if (access.blocked) return null;
  return (
    <ScopedPatientDetail
      key={JSON.stringify([access.epoch, patientId, online])}
      patientId={patientId}
      tab={tab}
      accessEpoch={online ? access.epoch : null}
    />
  );
}

function ScopedPatientDetail({
  patientId,
  tab,
  accessEpoch,
}: {
  patientId: string;
  tab: Tab;
  accessEpoch: number | null;
}) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.searchStr });
  const encounterSearch = new URLSearchParams(search);
  const encounterId = encounterSearch.get("encounterId");
  const tabPanelRef = useRef<HTMLDivElement>(null);
  const [omniOpen, setOmniOpen] = useState(false);
  const calculatorActions = useRef<EncounterCalculatorActions>(null);
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const role = session.data?.user?.role ?? "viewer";
  const canReadClinical = roleHasPermission(role, "records:read");
  const canWrite = roleHasPermission(role, "clinical:write");
  const canWritePatients = roleHasPermission(role, "patients:write");
  const canExport = canWrite && canReadClinical;
  const timelineVisible = tab === "linha";
  const encounterVisible = tab === "consulta";
  const selectTab = useCallback(
    (nextTab: Tab) =>
      navigate({
        to: "/patients/$patientId",
        params: { patientId },
        search: { tab: nextTab },
        hash: "",
        replace: true,
      }),
    [navigate, patientId],
  );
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
    enabled: canReadClinical && (tab === "resumo" || timelineVisible || tab === "revisoes"),
  });
  const clinicalSummaryQuery = useQuery({
    queryKey: queryKeys.clinicalSummary(patientId),
    queryFn: () => getClinicalSummary(patientId),
    enabled: canReadClinical && tab === "resumo",
  });
  const patientSafetyQuery = useQuery({
    queryKey: queryKeys.patientSafety(patientId),
    queryFn: () => listPatientSafetyEntries(patientId),
    enabled: canReadClinical,
  });
  const vitalSignsQuery = useQuery({
    queryKey: queryKeys.vitalSigns(patientId),
    queryFn: () => listVitalSigns(patientId),
    enabled: canReadClinical && (tab === "resumo" || timelineVisible || encounterVisible),
  });
  const consultationsKey = queryKeys.consultations(patientId);
  const consultationsQuery = useQuery({
    queryKey: consultationsKey,
    refetchOnMount: "always",
    enabled: canReadClinical,
    queryFn: async () => requirePatientChartList(patientId, await listConsultations(patientId)),
  });
  const context = resolveChartEncounter(patientId, accessEpoch, consultationsQuery);
  const contextReady = context.kind !== "unresolved";
  const contextKey = contextReady ? chartEncounterKey(context) : undefined;
  const activeEncounter = context.kind === "active" ? context.encounter : null;
  const assertEncounterCurrent = (target?: ClinicalFormTarget) => {
    if (
      target &&
      (context.kind === "unresolved" ||
        target.patientId !== patientId ||
        (target.consultationId ?? null) !==
          (context.kind === "active" ? context.encounter.id : null) ||
        (target.authorUserId !== undefined && target.authorUserId !== session.data?.user?.id))
    ) {
      throw new Error("O registro não pertence ao paciente, atendimento e profissional atuais.");
    }
    assertChartSnapshotCurrent(
      context,
      patientId,
      mounted.current && isOnline() ? getAccessEpoch() : null,
      queryClient.getQueryState<Awaited<ReturnType<typeof listConsultations>>>(consultationsKey),
    );
  };
  const prescriptionsQuery = useQuery({
    queryKey: queryKeys.prescriptions(patientId),
    queryFn: () => listPrescriptions(patientId),
    enabled:
      canReadClinical &&
      (tab === "resumo" ||
        timelineVisible ||
        encounterVisible ||
        tab === "receitas" ||
        tab === "revisoes"),
  });
  const examsQuery = useQuery({
    queryKey: queryKeys.examRequests(patientId),
    queryFn: () => listExamRequests(patientId),
    enabled:
      canReadClinical &&
      (tab === "resumo" ||
        timelineVisible ||
        encounterVisible ||
        tab === "exames" ||
        tab === "revisoes"),
  });
  const documentsQuery = useQuery({
    queryKey: queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    enabled:
      canReadClinical &&
      (tab === "resumo" || timelineVisible || encounterVisible || tab === "exames"),
  });
  const certificatesQuery = useQuery({
    queryKey: queryKeys.certificates(patientId),
    queryFn: () => listCertificates(patientId),
    enabled:
      canReadClinical &&
      (tab === "resumo" ||
        timelineVisible ||
        encounterVisible ||
        tab === "atestados" ||
        tab === "revisoes"),
  });

  const refreshPatient = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.patient(patientId) }),
    [patientId, queryClient],
  );
  const refreshSummary = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.clinicalSummary(patientId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.patientSafety(patientId) }),
    ]);
  }, [patientId, queryClient]);
  const refreshSafety = useCallback(
    async () => queryClient.invalidateQueries({ queryKey: queryKeys.patientSafety(patientId) }),
    [patientId, queryClient],
  );
  const refreshVitals = useCallback(
    async () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.vitalSigns(patientId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.patientLongitudinal(patientId) }),
      ]).then(() => undefined),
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
    mutationFn: () => {
      assertEncounterCurrent();
      return startConsultation({ patientId, appointmentId: null });
    },
    onSuccess: async ({ consultation }) => {
      if (
        !mounted.current ||
        getAccessEpoch() !== accessEpoch ||
        consultation.patientId !== patientId
      )
        return;
      // A list fetched before starting must not overwrite the newly opened encounter.
      await queryClient.cancelQueries({ queryKey: consultationsKey, exact: true });
      if (!mounted.current || getAccessEpoch() !== accessEpoch) return;
      queryClient.setQueryData<Awaited<ReturnType<typeof listConsultations>>>(
        consultationsKey,
        (current) => ({
          consultations: [
            consultation,
            ...(current?.consultations ?? []).filter((item) => item.id !== consultation.id),
          ],
        }),
      );
      void selectTab("consulta");
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
        queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
    },
  });

  useEffect(() => {
    if (canReadClinical) preloadPatientTab(tab);
  }, [canReadClinical, tab]);

  const patient = patientQuery.data?.patient;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.shiftKey || event.isComposing) return;
      if (
        canWrite &&
        contextReady &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        document.dispatchEvent(new CustomEvent("pluma-save-consultation"));
      }
      if (
        canWrite &&
        contextReady &&
        // Never stack the Omni over another open modal (export, safety add…).
        shouldOpenQuickDialog(event, hasOpenModal(document))
      ) {
        event.preventDefault();
        setOmniOpen(true);
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      const isEditable = Boolean(
        target &&
        (target.isContentEditable ||
          target.closest(
            "input, textarea, select, [contenteditable='true'], [contenteditable='']",
          )),
      );
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.repeat &&
        !event.isComposing &&
        !isEditable &&
        canReadClinical &&
        !hasOpenModal(document)
      ) {
        const key = event.key.toLowerCase();
        if (key === "n") {
          event.preventDefault();
          void selectTab("consulta");
        } else if (key === "p") {
          event.preventDefault();
          void selectTab("receitas");
        } else if (key === "e") {
          event.preventDefault();
          void selectTab("exames");
        } else if (key === "a") {
          event.preventDefault();
          void selectTab("atestados");
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [canReadClinical, canWrite, contextReady, selectTab]);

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

  if (patientQuery.isError || !patient || patient.id !== patientId) {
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

  if (!canReadClinical) {
    return (
      <div className="grid min-w-0 max-w-3xl gap-3">
        <Panel>
          <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text">
            {patient.fullName}
          </h1>
          <p className="mt-1 text-sm text-clinical-muted">
            Visualização cadastral (acesso clínico restrito ao perfil de atendimento).
          </p>
        </Panel>
        <LazySection
          resetKey="cadastro-recepcao"
          fallback={<DataState kind="loading" message="Carregando cadastro do paciente..." />}
        >
          <PatientEditPanel
            canWrite={canWritePatients}
            canEditNotes={false}
            patient={patient}
            onSaved={refreshPatient}
          />
        </LazySection>
      </div>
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
  const handoverState = resolveDocumentHandover([
    classifyHandoverResource("receitas", prescriptionsQuery),
    classifyHandoverResource("exames", examsQuery),
    classifyHandoverResource("atestados", certificatesQuery),
    classifyHandoverResource("arquivos", documentsQuery),
  ]);
  const unavailable = !contextReady && (
    <DataState
      kind={
        context.reason === "loading" ||
        (context.reason === "stale" && consultationsQuery.isFetching)
          ? "loading"
          : "error"
      }
      message={
        context.reason === "loading"
          ? "Carregando contexto do atendimento…"
          : context.reason === "error"
            ? "Não foi possível confirmar o atendimento deste paciente."
            : "Aguardando confirmação atual do atendimento."
      }
      onRetry={() => consultationsQuery.refetch()}
    />
  );

  const chart = (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <PatientHeader
        canWrite={canWrite}
        canExport={canExport}
        patient={patient}
        safetyEntries={patientSafetyEntries}
        compactSafety={tab === "resumo"}
        safetyState={safetyState}
        onAttend={() => startEncounterMutation.mutate()}
        encounterContextReady={contextReady}
        attendPending={startEncounterMutation.isPending}
        hasActiveEncounter={Boolean(activeEncounter)}
        attending={
          tab === "consulta" &&
          Boolean(activeEncounter) &&
          (!encounterId || encounterId === activeEncounter?.id)
        }
        canScheduleFirstConsultation={contextReady && !consultations.length}
        onSafetySaved={refreshSafety}
        onOpenOmni={() => setOmniOpen(true)}
        onPreloadOmni={preloadOmniDialog}
      />
      {/* isolate: tab buttons are relative z-10 above the sliding indicator;
          without a stacking context here they paint over the sticky patient
          header (also z-10, earlier in the DOM) while scrolling. */}
      <div
        className="no-print relative isolate grid min-w-0 grid-cols-4 gap-0.5 rounded-lg border border-clinical-border bg-clinical-surface p-1 md:flex md:flex-wrap md:gap-1"
        role="tablist"
        aria-label="Seções do prontuário"
      >
        <SlidingIndicator
          activeKey={tab}
          className="rounded-md bg-clinical-surface-subtle ring-1 ring-inset ring-clinical-primary/35"
        />
        {patientTabs.map(({ id, label }) => (
          <button
            key={id}
            data-slide-key={id}
            id={`tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls="patient-tab-panel"
            tabIndex={tab === id ? 0 : -1}
            className={[
              "relative z-10 min-h-11 min-w-0 rounded-md px-1 py-1.5 text-center text-xs font-medium leading-tight break-words md:min-h-9 md:px-2.5 md:whitespace-nowrap transition-colors duration-[var(--motion-duration-fast)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary md:text-[13px]",
              tab === id
                ? "font-semibold text-clinical-primary"
                : "text-clinical-muted hover:text-clinical-text",
            ].join(" ")}
            onClick={() => void selectTab(id)}
            onMouseEnter={() => preloadPatientTab(id)}
            onFocus={() => preloadPatientTab(id)}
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
        <LazySection
          resetKey={tab}
          fallback={<DataState kind="loading" message="Carregando seção do prontuário..." />}
        >
          {tab === "resumo" ? (
            <PatientOverview
              key={patientId}
              patient={patient}
              canWrite={canWrite}
              encounterContext={context}
              summary={clinicalSummaryQuery}
              safety={patientSafetyQuery}
              vitals={vitalSignsQuery}
              longitudinal={longitudinalQuery}
              consultations={consultationsQuery}
              exams={examsQuery}
              prescriptions={prescriptionsQuery}
              certificates={certificatesQuery}
              documents={documentsQuery}
              refreshers={{
                summary: refreshSummary,
                safety: refreshSafety,
                vitals: refreshVitals,
                longitudinal: refreshLongitudinal,
              }}
            />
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
                patientId={patientId}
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
            !contextReady ? (
              unavailable
            ) : (
              <EncounterWorkspace
                calculatorActionsRef={calculatorActions}
                encounterId={encounterId}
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
                handoverState={handoverState}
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
            !contextReady ? (
              unavailable
            ) : prescriptionsQuery.isError || (canWrite && patientSafetyQuery.isError) ? (
              <DataState
                kind="error"
                message="Receitas bloqueadas: histórico ou segurança clínica indisponível."
                onRetry={() => Promise.all([refreshPrescriptions(), refreshSafety()])}
              />
            ) : prescriptionsQuery.isPending || (canWrite && patientSafetyQuery.isPending) ? (
              <DataState kind="loading" message="Carregando receitas e alertas..." />
            ) : (
              <PrescriptionPanel
                key={contextKey}
                canWrite={canWrite}
                patient={patient}
                consultationId={activeEncounter?.id ?? null}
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
            !contextReady ? (
              unavailable
            ) : (
              <div key={contextKey} className="grid min-w-0 gap-3">
                <nav
                  aria-label="Seções de exames"
                  className="no-print flex flex-wrap items-center gap-1 rounded-md border border-clinical-border bg-clinical-surface p-1"
                >
                  <SectionJump id="patient-lab-results">Resultados laboratoriais</SectionJump>
                  {examsQuery.isSuccess && documentsQuery.isSuccess ? (
                    <>
                      <SectionJump id="patient-exam-requests">Solicitar exames</SectionJump>
                      <SectionJump id="exam-requests-history">
                        Solicitações anteriores
                        {examRequests.length ? ` (${examRequests.length})` : ""}
                      </SectionJump>
                      <SectionJump id="patient-documents-history">
                        Arquivos{patientDocuments.length ? ` (${patientDocuments.length})` : ""}
                      </SectionJump>
                    </>
                  ) : null}
                </nav>
                <SectionAnchor id="patient-lab-results">
                  <LabsPanel
                    patientId={patientId}
                    consultationId={activeEncounter?.id ?? null}
                    allowOcr={
                      !activeEncounter || consultationAllowsAi(activeEncounter.aiPreference)
                    }
                    canWrite={canWrite}
                    showTrends
                    {...(consultationsQuery.data?.consultations
                      ? { consultations: consultationsQuery.data.consultations }
                      : {})}
                    onSaved={refreshLongitudinal}
                  />
                </SectionAnchor>
                {examsQuery.isError || documentsQuery.isError ? (
                  <DataState
                    kind="error"
                    message="Não foi possível carregar exames ou documentos."
                    onRetry={() => refreshExamsAndDocuments()}
                  />
                ) : examsQuery.isPending || documentsQuery.isPending ? (
                  <DataState kind="loading" message="Carregando exames e documentos..." />
                ) : (
                  <SectionAnchor id="patient-exam-requests">
                    <ExamRequestPanel
                      canWrite={canWrite}
                      patient={patient}
                      consultationId={activeEncounter?.id ?? null}
                      examRequests={examRequests}
                      patientDocuments={patientDocuments}
                      onSaved={refreshExamsAndDocuments}
                    />
                  </SectionAnchor>
                )}
              </div>
            )
          ) : null}
          {tab === "atestados" ? (
            !contextReady ? (
              unavailable
            ) : certificatesQuery.isError ? (
              <DataState
                kind="error"
                message="Não foi possível carregar os atestados."
                onRetry={() => certificatesQuery.refetch()}
              />
            ) : certificatesQuery.isPending ? (
              <DataState kind="loading" message="Carregando atestados..." />
            ) : (
              <CertificatePanel
                key={contextKey}
                canWrite={canWrite}
                patient={patient}
                consultationId={activeEncounter?.id ?? null}
                certificates={certificates}
                onSaved={refreshCertificates}
              />
            )
          ) : null}
          {tab === "revisoes" ? (
            [
              consultationsQuery,
              prescriptionsQuery,
              examsQuery,
              certificatesQuery,
              patientSafetyQuery,
              longitudinalQuery,
            ].some((query) => query.isError) ? (
              <DataState
                kind="error"
                message="Não foi possível carregar todos os registros para revisão."
                onRetry={() => refreshAllClinical()}
              />
            ) : [
                consultationsQuery,
                prescriptionsQuery,
                examsQuery,
                certificatesQuery,
                patientSafetyQuery,
                longitudinalQuery,
              ].some((query) => query.isPending) ? (
              <DataState kind="loading" message="Carregando registros e revisões…" />
            ) : (
              <PatientRevisionPanel
                key={encounterSearch.get("record") ?? patientId}
                initialRecord={encounterSearch.get("record") ?? undefined}
                vitals={longitudinalQuery.data?.vitals ?? []}
                patientId={patientId}
                consultations={consultations}
                prescriptions={prescriptions}
                examRequests={examRequests}
                certificates={certificates}
                safetyEntries={patientSafetyEntries}
                labs={longitudinalQuery.data?.labs ?? []}
              />
            )
          ) : null}
          {tab === "cadastro" ? (
            <div className="grid min-w-0 max-w-3xl items-start gap-3">
              <PatientEditPanel canWrite={canWrite} patient={patient} onSaved={refreshPatient} />
              <PatientExtendedPanel patient={patient} canWrite={canWrite} />
            </div>
          ) : null}
        </LazySection>
      </div>
      {canWrite && omniOpen && contextReady ? (
        <LazySection resetKey="omni" modal onClose={() => setOmniOpen(false)} fallback={null}>
          <OmniDialog
            key={contextKey}
            patient={patient}
            consultationId={activeEncounter?.id ?? null}
            {...(tab === "consulta" &&
              activeEncounter && {
                onCalculate: async (calculatorId: string, signal: AbortSignal) => {
                  if (!calculatorActions.current)
                    throw new Error("Abra a evolução do atendimento.");
                  return calculatorActions.current.calculate(calculatorId, signal);
                },
              })}
            onClose={() => setOmniOpen(false)}
            onCommitted={refreshOmniResources}
          />
        </LazySection>
      ) : null}
    </div>
  );
  return <ChartCommitGuard value={assertEncounterCurrent}>{chart}</ChartCommitGuard>;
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
      <div className="rounded-md border border-clinical-border bg-clinical-surface p-4">
        <PanelSkeleton rows={4} label={message.replace(/\.+$/u, "")} />
      </div>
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
