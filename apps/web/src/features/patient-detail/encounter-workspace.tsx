import { useId, useImperativeHandle, useRef, useState, type ComponentProps, type Ref } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CheckCircle2, MessageSquare, Plus, Printer } from "lucide-react";
import { encounterProposalGenerationLabel } from "@pluma/client-runtime";
import type { HandoverState } from "@pluma/client-runtime/document-handover";
import type { RxSuggestionContext } from "@pluma/client-runtime/rx-library";
import {
  buildClinicalVariableMap,
  resolveTemplateVariables,
} from "@pluma/client-runtime/template-sections";
import { emptyRichDocumentPurpose } from "@pluma/contracts/clinical/document-purpose";
import {
  consultationAiPreferenceOptions,
  consultationAllowsAi,
  type Consultation,
  type ConsultationAiPreference,
} from "@pluma/contracts/consultation";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { richTextToPlainText } from "@pluma/shared/rich-text";
import { DropdownMenu, DropdownMenuItem, SlidingIndicator, useToast } from "@pluma/ui";
import { useConfirmDialog } from "../../components/confirm-dialog";
import {
  Button,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { useAccessScope } from "../../lib/access-scope";
import { useReportActiveEncounter } from "../../lib/active-encounter-sync";
import {
  clinicalApi,
  getEncounterDraft,
  getSession,
  queryKeys,
  updateConsultation,
  type listCertificates,
  type listConsultations,
  type listExamRequests,
  type listPatientDocuments,
  type listPrescriptions,
  type listVitalSigns,
} from "../../lib/api";
import {
  createEncounterDocument,
  deleteEncounterDocument,
  listEncounterDocuments,
  restoreEncounterDocument,
} from "../../lib/api/encounter-documents";
import { listLibraryTemplates } from "../../lib/api/library";
import { DesktopAudioBar } from "../encounters/desktop-audio-bar";
import { buildSignedEncounterDocuments } from "../encounters/patient-document-share";
import { PrintPreviewModal } from "../encounters/print-preview-modal";
import { ReturnReviewPanel } from "./care-plan-panel";
import { CertificatePanel } from "./certificate-panel";
import { useChartCommitGuard } from "./chart-commit-guard";
import { ConsultationPanel, type EncounterNoteActions } from "./consultation-panel";
import { AdditionalDocument } from "./encounter-additional-document";
import { EncounterAiSidebar } from "./encounter-ai-sidebar";
import { EncounterAudioReviewControl, useEncounterAudioReview } from "./encounter-audio-review";
import { ClosedEncounterWorkspace, CompletedEncounterPreview } from "./encounter-closed-workspace";
import { EncounterTranscripts, useEncounterLive } from "./encounter-live";
import { ExamRequestPanel } from "./exam-request-panel";
import { formatDateTime } from "./helpers";
import { LabsPanel } from "./labs-panel";
import { PrescriptionPanel } from "./prescription-panel";
import type { Patient } from "./types";
import { isTypedRichDocument, TypedAdditionalDocument } from "./typed-additional-document";
import { VitalsPanel } from "./vitals-panel";

type Consultations = Awaited<ReturnType<typeof listConsultations>>["consultations"];
interface EncounterRefreshers {
  consultations: () => Promise<void>;
  vitals: () => Promise<void>;
  prescriptions: () => Promise<void>;
  examsAndDocuments: () => Promise<void>;
  certificates: () => Promise<void>;
  longitudinal: () => Promise<void>;
}

export interface EncounterCalculatorActions {
  calculate: (
    calculatorId: string,
    signal: AbortSignal,
  ) => Promise<readonly import("@pluma/contracts/medcalc/extraction").ScoreProposalCard[]>;
}

export function EncounterWorkspace({
  encounterId,
  calculatorActionsRef,
  suggestTranscription,
  reviewOnOpen,
  informationOnOpen,
  canWrite,
  patient,
  consultations,
  vitalSigns,
  prescriptions,
  examRequests,
  patientDocuments,
  certificates,
  safetyEntries,
  safetyState,
  onRetrySafety,
  recordsState,
  handoverState,
  onRetryRecords,
  startPending,
  startError,
  onStart,
  refreshers,
}: {
  encounterId: string | null;
  calculatorActionsRef?: Ref<EncounterCalculatorActions> | undefined;
  suggestTranscription: boolean;
  reviewOnOpen: boolean;
  informationOnOpen: boolean;
  canWrite: boolean;
  patient: Patient;
  consultations: Consultations;
  vitalSigns: Awaited<ReturnType<typeof listVitalSigns>>["vitalSigns"];
  prescriptions: Awaited<ReturnType<typeof listPrescriptions>>["prescriptions"];
  examRequests: Awaited<ReturnType<typeof listExamRequests>>["examRequests"];
  patientDocuments: Awaited<ReturnType<typeof listPatientDocuments>>["patientDocuments"];
  certificates: Awaited<ReturnType<typeof listCertificates>>["medicalCertificates"];
  safetyEntries: PatientSafetyEntry[];
  safetyState: "loading" | "error" | "ready";
  onRetrySafety: () => void;
  recordsState: "loading" | "error" | "ready";
  handoverState: HandoverState;
  onRetryRecords: () => void;
  startPending: boolean;
  startError: Error | null;
  onStart: () => void;
  refreshers: EncounterRefreshers;
}) {
  const access = useAccessScope();
  const active =
    consultations.find(
      (consultation) =>
        consultation.status === "in_progress" && (!encounterId || consultation.id === encounterId),
    ) ?? null;
  const completed = consultations.filter((consultation) => consultation.status === "completed");

  if (access.blocked) return null;
  if (!active) {
    const opened = completed.find(({ id }) => id === encounterId);
    if (opened)
      return (
        <CompletedEncounterPreview
          key={opened.id}
          encounter={opened}
          patient={patient}
          prescriptions={prescriptions}
          examRequests={examRequests}
          certificates={certificates}
          recordsState={recordsState}
          handoverState={handoverState}
          onRetryRecords={onRetryRecords}
          patientDocuments={patientDocuments}
          canWrite={canWrite}
          onReopened={refreshers.consultations}
        />
      );

    if (encounterId)
      return (
        <Panel>
          <output className="block">Atendimento indisponível.</output>
        </Panel>
      );

    return (
      <ClosedEncounterWorkspace
        canWrite={canWrite}
        patient={patient}
        completed={completed}
        handoverState={handoverState}
        onRetryRecords={onRetryRecords}
        prescriptions={prescriptions}
        examRequests={examRequests}
        certificates={certificates}
        startPending={startPending}
        startError={startError}
        onStart={onStart}
        onSaved={refreshers.consultations}
      />
    );
  }

  return (
    <ActiveEncounterWorkspace
      canWrite={canWrite}
      key={`${access.epoch}:${active.id}:${informationOnOpen}:${reviewOnOpen}`}
      patient={patient}
      active={active}
      calculatorActionsRef={calculatorActionsRef}
      suggestTranscription={suggestTranscription}
      reviewOnOpen={reviewOnOpen}
      informationOnOpen={informationOnOpen}
      vitalSigns={vitalSigns}
      prescriptions={prescriptions}
      examRequests={examRequests}
      patientDocuments={patientDocuments}
      certificates={certificates}
      safetyEntries={safetyEntries}
      safetyState={safetyState}
      onRetrySafety={onRetrySafety}
      recordsState={recordsState}
      onRetryRecords={onRetryRecords}
      refreshers={refreshers}
    />
  );
}

type WorkspaceTab =
  { kind: "information" | "context" | "evolution" } | { kind: "document"; id: string };
type Conduct = "Sinais" | "Labs" | "Receitas" | "Exames" | "Atestados";
const conductTabs: readonly Conduct[] = ["Sinais", "Labs", "Receitas", "Exames", "Atestados"];

const baseTabs = [
  { kind: "information", label: "Informações" },
  { kind: "context", label: "Contexto do atendimento" },
  { kind: "evolution", label: "Evolução principal" },
] as const;

function reveal(section: HTMLElement | null) {
  if (!section) return;
  section.focus({ preventScroll: true });
  section.scrollIntoView({ block: "start" });
}

const counted = (count: number, singular: string, plural: string) =>
  `${count} ${count === 1 ? singular : plural}`;

function formatLinkedRecordSummary(counts: {
  vitals: number;
  prescriptions: number;
  examRequests: number;
  certificates: number;
}): string {
  const parts: string[] = [];
  if (counts.vitals > 0) parts.push(counted(counts.vitals, "sinal vital", "sinais vitais"));
  if (counts.prescriptions > 0) parts.push(counted(counts.prescriptions, "receita", "receitas"));
  if (counts.examRequests > 0) parts.push(counted(counts.examRequests, "exame", "exames"));
  if (counts.certificates > 0) parts.push(counted(counts.certificates, "atestado", "atestados"));
  return parts.length > 0 ? parts.join(" · ") : "Nenhum registro vinculado";
}

function ActiveEncounterWorkspace({
  canWrite,
  patient,
  active,
  calculatorActionsRef,
  suggestTranscription,
  reviewOnOpen,
  informationOnOpen,
  vitalSigns,
  prescriptions,
  examRequests,
  patientDocuments,
  certificates,
  safetyEntries,
  safetyState,
  onRetrySafety,
  recordsState,
  onRetryRecords,
  refreshers,
}: Pick<
  ComponentProps<typeof EncounterWorkspace>,
  | "canWrite"
  | "patient"
  | "calculatorActionsRef"
  | "suggestTranscription"
  | "reviewOnOpen"
  | "informationOnOpen"
  | "vitalSigns"
  | "prescriptions"
  | "examRequests"
  | "patientDocuments"
  | "certificates"
  | "safetyEntries"
  | "safetyState"
  | "onRetrySafety"
  | "recordsState"
  | "onRetryRecords"
  | "refreshers"
> & { active: Consultation }) {
  const live = useEncounterLive(active.id, patient.id, active.aiPreferenceRecordedAt ?? null);
  const [desktopRecording, setDesktopRecording] = useState(false);
  const recording = desktopRecording || live.recording;
  useReportActiveEncounter(
    active.id,
    live.client?.doc.clientID ?? null,
    canWrite && live.connection === "connected",
  );
  const navigate = useNavigate();
  const audioReview = useEncounterAudioReview(
    active.id,
    canWrite,
    recording,
    live.finals,
    live.proposals,
  );
  const connected = live.connection === "connected";
  const noteActions = useRef<EncounterNoteActions>(null);
  const paneId = useId();
  const [tab, setTab] = useState<WorkspaceTab>({
    kind: informationOnOpen ? "information" : "evolution",
  });
  const [dock, setDock] = useState<"ai" | "transcript" | "conduct">("transcript");
  const [conduct, setConduct] = useState<Conduct>("Sinais");
  const toolsRef = useRef<HTMLElement>(null);
  const evolutionRef = useRef<HTMLElement>(null);
  const aiPreference = useMutation({
    mutationFn: (value: ConsultationAiPreference) =>
      updateConsultation(active.id, { expectedUpdatedAt: active.updatedAt, aiPreference: value }),
    onSettled: refreshers.consultations,
  });
  const aiAllowed =
    consultationAllowsAi(active.aiPreference) &&
    (!aiPreference.isPending || consultationAllowsAi(aiPreference.variables));
  const aiNote = useMutation({
    mutationFn: (note: string) =>
      updateConsultation(active.id, {
        expectedUpdatedAt: active.updatedAt,
        aiDecisionSupportNote: note,
      }),
    onSettled: refreshers.consultations,
  });
  const visibleDock = aiAllowed ? dock : "conduct";
  useImperativeHandle(calculatorActionsRef, () => ({
    calculate: async (calculatorId, signal) => {
      if (!aiAllowed) throw new Error("Este atendimento está no modo sem IA.");
      if (!canWrite || !noteActions.current)
        throw new Error("Abra a evolução do atendimento e aguarde a sincronização.");
      await noteActions.current.prepareProposals();
      signal.throwIfAborted();
      const cards = await clinicalApi.proposeScores(active.id, { calculatorId }, signal);
      signal.throwIfAborted();
      for (const proposal of cards) live.receiveProposal({ kind: "score", proposal });
      setDock("ai");
      return cards;
    },
  }));
  const [liveClinicalContext, setLiveClinicalContext] = useState<RxSuggestionContext>(() => ({
    title: active.title,
    chiefComplaint: active.reasonForEncounter ?? "",
    assessment: active.assessment ?? "",
    plan: active.plan ?? "",
    clinicalContext: richTextToPlainText(active.richTextContentJson),
  }));
  const activeProblemsText = safetyEntries
    .filter((entry) => entry.category === "problem" && entry.status === "active")
    .map((entry) => [entry.label, entry.details].filter(Boolean).join(" "))
    .join(" ");
  const transcriptText = Object.values(live.finals)
    .map((turn) => turn.text)
    .join(" ");
  const rxSuggestionContext: RxSuggestionContext = {
    ...liveClinicalContext,
    activeProblems: activeProblemsText,
    clinicalContext: [liveClinicalContext.clinicalContext ?? "", transcriptText]
      .filter(Boolean)
      .join("\n"),
  };
  const [confirmingCompletion, setConfirmingCompletion] = useState(reviewOnOpen);
  const [printing, setPrinting] = useState(false);
  const [adding, setAdding] = useState<"blank" | "template" | null>(null);
  const [title, setTitle] = useState("");
  const requestId = useRef("");
  const [templateId, setTemplateId] = useState("");
  const [showTrash, setShowTrash] = useState(false);
  const [documentDirty, setDocumentDirty] = useState(false);
  const [documentBusy, setDocumentBusy] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { toast } = useToast();
  const client = useQueryClient();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const clinician = session.data?.user ?? null;
  const draftQuery = useQuery({
    queryKey: queryKeys.encounterDraft(active.id),
    queryFn: () => getEncounterDraft(active.id),
  });
  const documents = useQuery({
    queryKey: queryKeys.encounterDocuments(active.id),
    queryFn: () => listEncounterDocuments(active.id),
  });
  const trashed = useQuery({
    queryKey: [...queryKeys.encounterDocuments(active.id), "trash"],
    queryFn: () => listEncounterDocuments(active.id, true),
    enabled: showTrash,
  });
  const templates = useQuery({
    queryKey: [...queryKeys.clinicalLibraryRoot, "templates"],
    queryFn: () => listLibraryTemplates(),
    enabled: adding === "template",
  });
  const refreshDocuments = () =>
    client.invalidateQueries({ queryKey: queryKeys.encounterDocuments(active.id) });
  const assertDocumentContext = useChartCommitGuard();
  const documentAction = useMutation({
    mutationFn: async (action: { kind: "create" } | { kind: "trash" | "restore"; id: string }) => {
      assertDocumentContext({ patientId: patient.id, consultationId: active.id });
      if (action.kind === "restore") return restoreEncounterDocument(active.id, action.id);
      if (action.kind === "trash") return deleteEncounterDocument(active.id, action.id);
      const template = templates.data?.find(({ id }) => id === templateId);
      if (adding === "template" && !template) throw new Error("Selecione um modelo.");
      const purpose = template?.purposeTemplate?.kind;
      if (purpose) {
        if (
          purpose !== "referral" &&
          purpose !== "circumstantial_report" &&
          purpose !== "specialized_report" &&
          purpose !== "guidance"
        )
          throw new Error("Use os formulários de atestados e exames nas Condutas.");
        const kind =
          purpose === "referral" ? "referral" : purpose === "guidance" ? "guidance" : "report";
        return createEncounterDocument(active.id, {
          title: template.title,
          requestId: requestId.current,
          kind,
          templateId: template.id,
          purpose: emptyRichDocumentPurpose(purpose),
          contentJson: { type: "doc", content: [{ type: "paragraph" }] },
        });
      }
      return createEncounterDocument(active.id, {
        title: title.trim(),
        requestId: requestId.current,
        kind: template ? "custom" : "blank",
        purpose: { kind: "internal_record" },
        templateId: template?.id ?? null,
        contentJson: template
          ? resolveTemplateVariables(
              template.contentJson,
              buildClinicalVariableMap({
                patient,
                safetyEntries,
                consultationDate: active.consultationDate,
                clinician,
              }),
            )
          : undefined,
      });
    },
    onSuccess: async ({ document }, action) => {
      if (action.kind === "trash") {
        setTab({ kind: "evolution" });
        toast({ title: "Documento enviado para a lixeira", tone: "success" });
      } else {
        client.setQueryData(
          queryKeys.encounterDocuments(active.id),
          (prior: Awaited<ReturnType<typeof listEncounterDocuments>> | undefined) => ({
            documents: [
              ...(prior?.documents ?? []).filter(({ id }) => id !== document.id),
              document,
            ],
          }),
        );
        setTab({ kind: "document", id: document.id });
      }
      setDocumentDirty(false);
      setAdding(null);
      await refreshDocuments();
    },
  });
  const allowTabChange = async () =>
    !documentBusy &&
    (!documentDirty ||
      (await confirm({
        title: "Descartar alterações não salvas?",
        description: "As alterações deste documento ainda não foram salvas.",
        confirmLabel: "Descartar",
        tone: "danger",
      })));
  const selectTab = async (next: WorkspaceTab) => {
    if (!(await allowTabChange())) return false;
    setDocumentDirty(false);
    setTab(next);
    return true;
  };
  const linkedVitals = vitalSigns.filter((item) => item.consultationId === active.id);
  const linkedPrescriptions = prescriptions.filter((item) => item.consultationId === active.id);
  const linkedExamRequests = examRequests.filter((item) => item.consultationId === active.id);
  const linkedCertificates = certificates.filter((item) => item.consultationId === active.id);
  const canReviewCompletion =
    canWrite &&
    recordsState === "ready" &&
    draftQuery.isSuccess &&
    connected &&
    !documentBusy &&
    !documentDirty &&
    !recording;
  const generation = live.proposalGeneration;
  const openTools = (next: "ai" | "transcript" | "conduct") => {
    setDock(next);
    requestAnimationFrame(() => reveal(toolsRef.current));
  };
  const document =
    tab.kind === "document" ? documents.data?.documents.find(({ id }) => id === tab.id) : undefined;
  const tabs = [
    ...baseTabs,
    ...(documents.data?.documents ?? []).map(({ id, title: titleLocal }) => ({
      kind: "document" as const,
      id,
      label: titleLocal,
    })),
  ];

  const tabKey = (item: WorkspaceTab) => (item.kind === "document" ? item.id : item.kind);
  const signedDocs = buildSignedEncounterDocuments({
    patient,
    prescriptions: linkedPrescriptions,
    examRequests: linkedExamRequests,
    certificates: linkedCertificates,
  });

  if (live.connection === "auth-error") {
    return (
      <Panel>
        <p role="alert">O acesso ao atendimento ao vivo foi encerrado.</p>
      </Panel>
    );
  }

  return (
    <div className="grid min-w-0 gap-2 text-clinical-text">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="break-words text-sm font-semibold md:text-base">{active.title}</h2>
            <span className="text-xs text-clinical-muted">
              {active.modality === "telemedicine" ? "Telemedicina" : "Presencial"} · Em andamento ·{" "}
              <time dateTime={active.startedAt}>{formatDateTime(active.startedAt)}</time>
            </span>
          </div>
        </div>
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
          {canWrite && aiAllowed && (
            <Button
              size="sm"
              variant="secondary"
              className="shrink-0 whitespace-nowrap"
              onClick={() => {
                void navigate({
                  to: "/chat",
                  search: { patientId: patient.id, consultationId: active.id },
                });
              }}
            >
              <MessageSquare size={14} /> Assistente Clínico
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            className="shrink-0 whitespace-nowrap"
            disabled={
              !documents.isSuccess || recordsState !== "ready" || documentDirty || documentBusy
            }
            onClick={() => setPrinting(true)}
          >
            <Printer size={14} /> Imprimir documentos
          </Button>
        </div>
      </header>

      {/* Idle, this bar is only its buttons: shrink it to fit instead of a
          full-width empty strip above the consultation. It stretches again
          when there is a recording/generation message to show. */}
      <div
        className={`sticky top-11 z-[6] flex flex-wrap items-center justify-end gap-2 rounded-md border border-clinical-border bg-clinical-surface p-1 lg:top-28 ${recording || generation ? "" : "ml-auto w-fit max-w-full"}`}
      >
        {canWrite && aiAllowed ? (
          <output
            data-testid="encounter-proposal-generation"
            aria-hidden={!recording && !generation ? true : undefined}
            className={
              recording || generation ? "min-h-4 flex-1 px-2 text-xs text-clinical-muted" : "hidden"
            }
          >
            {recording
              ? "Você pode escrever a evolução durante a gravação."
              : generation
                ? encounterProposalGenerationLabel[generation]
                : "\u00a0"}
          </output>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          className="xl:hidden"
          onClick={() => openTools("conduct")}
        >
          Condutas
        </Button>
        {canWrite && (
          <Button
            size="sm"
            disabled={!canReviewCompletion}
            onClick={() => setConfirmingCompletion(true)}
          >
            <CheckCircle2 size={14} /> Revisar e concluir
          </Button>
        )}
      </div>

      {canWrite && aiAllowed && (
        <div
          id="encounter-recording"
          tabIndex={-1}
          className="grid min-w-0 gap-2 scroll-mt-28 focus-visible:outline-2 lg:scroll-mt-48"
        >
          <DesktopAudioBar
            client={live.client}
            connected={connected}
            encounterId={active.id}
            patientDocuments={patientDocuments}
            suggestTranscription={suggestTranscription}
            remoteMicrophones={live.remoteMicrophones}
            remoteRecorder={live.remoteRecorder}
            canStopRemote={live.canStopRemote}
            onRecordingChange={setDesktopRecording}
          />
        </div>
      )}
      <div className="grid min-w-0 items-stretch gap-2.5 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,27rem)]">
        <section
          ref={evolutionRef}
          id="encounter-evolution"
          tabIndex={-1}
          className="min-w-0 scroll-mt-44 lg:scroll-mt-48 rounded-md focus-visible:outline-2"
        >
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1 rounded-t-lg border border-clinical-border bg-clinical-surface p-1 sm:flex-nowrap">
            <div
              className="relative isolate flex min-w-0 basis-full flex-wrap sm:flex-1"
              role="tablist"
              tabIndex={-1}
              aria-label="Documentos do atendimento"
              onKeyDown={async (event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const current = tabs.findIndex((item) => tabKey(item) === tabKey(tab));
                const direction = event.key === "ArrowLeft" ? -1 : 1;
                const index =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? tabs.length - 1
                      : (current + direction + tabs.length) % tabs.length;
                const next = tabs[index];
                if (!next) return;
                const button =
                  event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index];
                if (tabKey(next) === tabKey(tab) || (await selectTab(next))) {
                  requestAnimationFrame(() => button?.focus());
                }
              }}
            >
              <SlidingIndicator
                activeKey={tabKey(tab)}
                mode="underline"
                className="bg-clinical-primary"
              />
              {tabs.map((item) => (
                <button
                  key={tabKey(item)}
                  data-slide-key={tabKey(item)}
                  type="button"
                  role="tab"
                  id={`${paneId}-${tabKey(item)}`}
                  aria-controls={paneId}
                  aria-selected={tabKey(tab) === tabKey(item)}
                  tabIndex={tabKey(tab) === tabKey(item) ? 0 : -1}
                  className={`relative z-10 min-h-9 max-w-52 break-words rounded-md px-2 py-1.5 text-left text-xs font-medium leading-tight [overflow-wrap:anywhere] transition-colors duration-[var(--motion-duration-fast)] hover:text-clinical-text focus-visible:outline-2 md:text-[13px] ${tabKey(tab) === tabKey(item) ? "text-clinical-text" : "text-clinical-muted"}`}
                  onClick={() => {
                    if (tabKey(item) !== tabKey(tab)) void selectTab(item);
                  }}
                  aria-label={item.label}
                >
                  {item.kind === "context" || item.kind === "evolution" ? (
                    <>
                      <span className="sm:hidden">
                        {item.kind === "context" ? "Contexto" : "Evolução"}
                      </span>
                      <span className="hidden sm:inline">{item.label}</span>
                    </>
                  ) : (
                    item.label
                  )}
                </button>
              ))}
            </div>
            {canWrite && (
              <DropdownMenu
                align="end"
                label="Adicionar documento"
                triggerClassName="flex min-h-11 items-center gap-1 whitespace-nowrap px-2 text-sm font-medium hover:bg-clinical-surface-subtle"
                trigger={
                  <>
                    <Plus size={16} aria-hidden /> Adicionar documento
                  </>
                }
              >
                {(["template", "blank"] as const).map((kind) => (
                  <DropdownMenuItem
                    key={kind}
                    onClick={async () => {
                      if (!(await allowTabChange())) return;
                      requestId.current = crypto.randomUUID();
                      setTitle("");
                      setTemplateId("");
                      setAdding(kind);
                    }}
                  >
                    {kind === "template" ? "A partir de modelo" : "Documento em branco"}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem onClick={() => setShowTrash(!showTrash)}>
                  {showTrash ? "Ocultar lixeira" : "Lixeira de documentos"}
                </DropdownMenuItem>
              </DropdownMenu>
            )}
          </div>
          <div
            id={paneId}
            role="tabpanel"
            aria-labelledby={`${paneId}-${tabKey(tab)}`}
            className="grid min-w-0 gap-2 py-2"
          >
            {tab.kind === "evolution" && (
              <details className="rounded-lg border border-clinical-border bg-clinical-surface px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium">
                  Uso de IA ·{" "}
                  {consultationAiPreferenceOptions.find(
                    ([value]) => value === active.aiPreference,
                  )?.[1] ?? "Escolha não registrada"}
                </summary>
                <div className="mt-2 grid gap-2 text-sm">
                  <p>
                    Explique ao paciente quando a IA apoiar o cuidado. Recusar não muda o
                    atendimento: você pode escrever a evolução e emitir receitas e pedidos
                    normalmente.
                  </p>
                  {canWrite && (
                    <Field label="Escolha sobre IA neste atendimento">
                      <Select
                        value={active.aiPreference ?? ""}
                        disabled={aiPreference.isPending || aiNote.isPending}
                        onChange={(event) => {
                          const choice = consultationAiPreferenceOptions.find(
                            ([value]) => value === event.target.value,
                          );
                          if (choice) aiPreference.mutate(choice[0]);
                        }}
                      >
                        <option value="" disabled>
                          Selecione uma opção
                        </option>
                        {consultationAiPreferenceOptions.map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}
                  {recording && <p>Ao desativar a IA, a captura em andamento será interrompida.</p>}
                  {aiPreference.isError && <p role="alert">{aiPreference.error.message}</p>}
                  {(active.aiPreference === "informed" || active.aiDecisionSupportNote) &&
                    (canWrite ? (
                      <form
                        key={active.aiDecisionSupportNote ?? ""}
                        className="grid gap-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const note = new FormData(event.currentTarget).get("aiDecisionSupport");
                          if (typeof note === "string") aiNote.mutate(note);
                        }}
                      >
                        <Field label="Como a IA apoiou a decisão médica">
                          <Textarea
                            name="aiDecisionSupport"
                            defaultValue={active.aiDecisionSupportNote}
                            maxLength={1000}
                            placeholder="Preencha somente se a IA apoiou uma decisão clínica."
                          />
                        </Field>
                        <div>
                          <Button
                            type="submit"
                            variant="secondary"
                            disabled={aiNote.isPending || aiPreference.isPending}
                          >
                            Registrar apoio da IA
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <p>{active.aiDecisionSupportNote}</p>
                    ))}
                  {aiNote.isError && <p role="alert">{aiNote.error.message}</p>}
                </div>
              </details>
            )}
            {active.status === "in_progress" && tab.kind === "information" && (
              <ReturnReviewPanel patientId={patient.id} consultationId={active.id} />
            )}
            <ConsultationPanel
              encounter={active}
              patient={patient}
              safetyEntries={safetyEntries}
              draftQuery={draftQuery}
              view={tab.kind === "information" || tab.kind === "evolution" ? tab.kind : null}
              review={
                confirmingCompletion
                  ? {
                      canConfirm: canReviewCompletion,
                      recording,
                      signedDocuments: signedDocs,
                      onClose: () => setConfirmingCompletion(false),
                      onEdit: () => {
                        void selectTab({ kind: "evolution" });
                        setConfirmingCompletion(false);
                      },
                    }
                  : null
              }
              onSaved={refreshers.consultations}
              realtime={live.client}
              synced={live.hasSynced}
              canWrite={canWrite}
              actionsRef={noteActions}
              onClinicalContextChange={setLiveClinicalContext}
            />
            {tab.kind === "context" && (
              <Panel>
                <h3 className="mb-2 font-semibold">Contexto prévio do paciente</h3>
                <p className="whitespace-pre-wrap break-words text-sm text-clinical-muted">
                  {active.backgroundContext || "Nenhum contexto prévio registrado."}
                </p>
              </Panel>
            )}
            {document && isTypedRichDocument(document) && (
              <TypedAdditionalDocument
                key={document.id}
                document={document}
                patient={patient}
                consultationId={active.id}
                canWrite={canWrite}
                onDirty={setDocumentDirty}
                onBusy={setDocumentBusy}
                onSaved={async () => {
                  setDocumentDirty(false);
                  await refreshDocuments();
                }}
                onTrash={() => documentAction.mutate({ kind: "trash", id: document.id })}
              />
            )}
            {document && !isTypedRichDocument(document) && (
              <AdditionalDocument
                key={canWrite ? document.id : document.updatedAt}
                consultationId={active.id}
                aiAllowed={aiAllowed}
                aiChoiceAt={active.aiPreferenceRecordedAt ?? null}
                consultationDate={active.consultationDate}
                patient={patient}
                safetyEntries={safetyEntries}
                clinician={clinician}
                document={document}
                canWrite={canWrite}
                onDirty={setDocumentDirty}
                onBusy={setDocumentBusy}
                prepareContext={async () => {
                  if (noteActions.current?.canEdit()) await noteActions.current.prepareProposals();
                }}
                onSaved={async () => {
                  setDocumentDirty(false);
                  await refreshDocuments();
                }}
                onTrash={() => documentAction.mutate({ kind: "trash", id: document.id })}
              />
            )}
            {tab.kind === "document" && !document && !documents.error && (
              <div className="grid justify-items-start gap-2">
                <output className="block">Documento indisponível.</output>
                <Button variant="secondary" onClick={() => void documents.refetch()}>
                  Recarregar documentos
                </Button>
              </div>
            )}
            {documents.error && (
              <Panel>
                <p role="alert">{documents.error.message}</p>
                <Button variant="secondary" onClick={() => void documents.refetch()}>
                  Recarregar documentos
                </Button>
              </Panel>
            )}
            {showTrash && (
              <Panel>
                <h3 className="mb-2 font-semibold">Lixeira de documentos</h3>
                {trashed.isPending && (
                  <LoadingNotice kind="load">Carregando lixeira...</LoadingNotice>
                )}
                {trashed.error && <p role="alert">{trashed.error.message}</p>}
                {trashed.data?.documents.length === 0 && <p>A lixeira está vazia.</p>}
                {trashed.data?.documents.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{item.title}</span>
                    <Button
                      variant="secondary"
                      disabled={documentAction.isPending}
                      onClick={async () => {
                        if (await allowTabChange())
                          documentAction.mutate({ kind: "restore", id: item.id });
                      }}
                    >
                      Restaurar
                    </Button>
                  </div>
                ))}
              </Panel>
            )}
            {documentAction.error && (
              <p role="alert" className="text-sm text-clinical-danger-ink">
                {documentAction.error.message}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {recordsState === "ready" ? (
                <p aria-label="Registros vinculados" className="text-xs text-clinical-muted">
                  {formatLinkedRecordSummary({
                    vitals: linkedVitals.length,
                    prescriptions: linkedPrescriptions.length,
                    examRequests: linkedExamRequests.length,
                    certificates: linkedCertificates.length,
                  })}
                </p>
              ) : recordsState === "loading" ? (
                <output aria-label="Registros vinculados" className="text-xs text-clinical-muted">
                  Carregando sinais e documentos do atendimento...
                </output>
              ) : (
                <p
                  role="alert"
                  aria-label="Registros vinculados"
                  className="text-xs text-clinical-danger-ink"
                >
                  Não foi possível carregar os registros vinculados.
                </p>
              )}
            </div>
          </div>
        </section>

        <aside
          ref={toolsRef}
          id="encounter-tools"
          tabIndex={-1}
          aria-label="Ferramentas do atendimento"
          className="grid min-w-0 content-start gap-2 scroll-mt-44 lg:scroll-mt-48 rounded-md focus-visible:outline-2"
        >
          <a
            href="#encounter-evolution"
            className="inline-flex min-h-9 items-center text-xs font-medium text-clinical-primary underline underline-offset-2 focus-visible:outline-2 xl:hidden"
          >
            Voltar ao registro do atendimento
          </a>
          <div className="grid gap-1 rounded-lg border border-clinical-border bg-clinical-surface p-1 xl:sticky xl:top-[9.625rem] xl:z-[5] xl:shadow-sm">
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { id: "transcript", label: "Transcrição" },
                  { id: "ai", label: "Revisar propostas" },
                  { id: "conduct", label: "Condutas" },
                ] as const
              )
                .filter(({ id }) => aiAllowed || id === "conduct")
                .map(({ id, label }) => (
                  <Button
                    key={id}
                    variant={
                      visibleDock === id ||
                      (id === "ai" && (generation === "ready" || generation === "partial"))
                        ? "secondary"
                        : "ghost"
                    }
                    aria-pressed={visibleDock === id}
                    onClick={() => openTools(id)}
                  >
                    {label}
                  </Button>
                ))}
            </div>
            {recordsState === "ready" ? (
              <div
                className="flex flex-wrap gap-1 border-t border-clinical-border pt-1"
                aria-label="Tipos de conduta"
              >
                {conductTabs.map((item) => (
                  <Button
                    key={item}
                    size="sm"
                    variant={visibleDock === "conduct" && conduct === item ? "secondary" : "ghost"}
                    aria-pressed={visibleDock === "conduct" && conduct === item}
                    onClick={() => {
                      setConduct(item);
                      setDock("conduct");
                      requestAnimationFrame(() => {
                        const heading = toolsRef.current?.querySelector<HTMLElement>(
                          "[data-conduct-active='true'] h2",
                        );
                        heading?.scrollIntoView({ block: "nearest" });
                      });
                    }}
                  >
                    {item}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
          {aiAllowed && (
            <div hidden={visibleDock !== "transcript"}>
              <EncounterTranscripts
                canWrite={canWrite}
                encounterId={active.id}
                recording={recording}
                remoteMicrophones={live.remoteMicrophones}
                remoteRecorder={live.remoteRecorder}
                connected={connected}
                finals={live.finals}
                interimsAtom={live.interimsAtom}
              />
            </div>
          )}
          {aiAllowed && (
            <div hidden={visibleDock !== "ai"}>
              <EncounterAudioReviewControl review={audioReview} />
              <EncounterAiSidebar
                key={active.aiPreferenceRecordedAt ?? "initial"}
                aiChoiceAt={active.aiPreferenceRecordedAt ?? null}
                audioReview={audioReview}
                encounterId={active.id}
                liveProposals={live.proposals}
                receiveProposal={live.receiveProposal}
                canInsert={connected && canWrite}
                generatingAutomatically={generation === "generating"}
                canPrescribe={canWrite && safetyState === "ready" && recordsState === "ready"}
                isEditorReady={() => Boolean(noteActions.current?.canEdit())}
                prepareProposals={async () => {
                  if (!noteActions.current) throw new Error("Aguarde o carregamento da evolução.");
                  await noteActions.current.prepareProposals();
                }}
                reviewingScribe={visibleDock === "ai"}
                scribeDestination={(proposal) =>
                  noteActions.current?.scribeDestination(proposal) ?? null
                }
                onInsertScore={(summary) => noteActions.current?.insertScore(summary) ?? false}
                onScoreApproved={refreshers.longitudinal}
                onPrescriptionApproved={refreshers.prescriptions}
              />
            </div>
          )}
          {recordsState === "ready" ? (
            <div hidden={visibleDock !== "conduct"}>
              <div
                hidden={conduct !== "Labs"}
                data-conduct-active={visibleDock === "conduct" && conduct === "Labs"}
              >
                <LabsPanel
                  patientId={patient.id}
                  consultationId={active.id}
                  allowOcr={aiAllowed}
                  canWrite={canWrite}
                  onSaved={refreshers.longitudinal}
                />
              </div>
              <div
                hidden={conduct !== "Sinais"}
                data-conduct-active={visibleDock === "conduct" && conduct === "Sinais"}
              >
                <VitalsPanel
                  canWrite={canWrite}
                  patientId={patient.id}
                  consultationId={active.id}
                  vitalSigns={linkedVitals}
                  onSaved={refreshers.vitals}
                  showHistory={!canWrite}
                />
              </div>
              <div
                hidden={conduct !== "Receitas"}
                data-conduct-active={visibleDock === "conduct" && conduct === "Receitas"}
              >
                {!canWrite || safetyState === "ready" ? (
                  <PrescriptionPanel
                    canWrite={canWrite}
                    patient={patient}
                    consultationId={active.id}
                    prescriptions={prescriptions}
                    safetyEntries={safetyEntries}
                    onSaved={refreshers.prescriptions}
                    showHistory={!canWrite}
                    clinicalContext={rxSuggestionContext}
                  />
                ) : (
                  <Panel>
                    <SectionHeader
                      title="Receitas bloqueadas"
                      description={
                        safetyState === "loading"
                          ? "Aguarde o carregamento de alergias e alertas."
                          : "Não foi possível carregar alergias e alertas."
                      }
                    />

                    {safetyState === "error" && (
                      <Button variant="secondary" onClick={onRetrySafety}>
                        Recarregar segurança clínica
                      </Button>
                    )}
                  </Panel>
                )}
              </div>
              <div
                hidden={conduct !== "Exames"}
                data-conduct-active={visibleDock === "conduct" && conduct === "Exames"}
              >
                <ExamRequestPanel
                  canWrite={canWrite}
                  patient={patient}
                  consultationId={active.id}
                  examRequests={examRequests}
                  patientDocuments={patientDocuments}
                  onSaved={refreshers.examsAndDocuments}
                  showHistory={!canWrite}
                  showDocuments={!canWrite}
                />
              </div>
              <div
                hidden={conduct !== "Atestados"}
                data-conduct-active={visibleDock === "conduct" && conduct === "Atestados"}
              >
                <CertificatePanel
                  canWrite={canWrite}
                  patient={patient}
                  consultationId={active.id}
                  certificates={certificates}
                  onSaved={refreshers.certificates}
                  showHistory={!canWrite}
                />
              </div>
            </div>
          ) : (
            <Panel>
              <SectionHeader
                title="Condutas temporariamente indisponíveis"
                description={
                  recordsState === "loading"
                    ? "Carregando sinais e documentos do atendimento..."
                    : "A conclusão e novas emissões estão bloqueadas enquanto houver dados clínicos indisponíveis."
                }
              />

              {recordsState === "error" && (
                <Button variant="secondary" onClick={onRetryRecords}>
                  Recarregar dados clínicos
                </Button>
              )}
            </Panel>
          )}
        </aside>
      </div>

      {confirmDialog}
      {adding && canWrite && (
        <dialog
          ref={openWorkspaceDialog}
          onCancel={(event) => {
            if (documentAction.isPending) event.preventDefault();
            else setAdding(null);
          }}
          aria-label="Adicionar documento"
          className={workspaceDialog}
        >
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              documentAction.mutate({ kind: "create" });
            }}
          >
            <h3 className="text-lg font-semibold">Adicionar documento</h3>
            {adding === "template" && (
              <Field label="Modelo">
                <Select
                  value={templateId}
                  onChange={(event) => {
                    const id = event.target.value;
                    requestId.current = crypto.randomUUID();
                    setTemplateId(id);
                    setTitle(templates.data?.find((item) => item.id === id)?.title ?? "");
                  }}
                >
                  <option value="">Selecione um modelo</option>
                  {templates.data
                    ?.filter(
                      (item) =>
                        !item.purposeTemplate ||
                        [
                          "referral",
                          "circumstantial_report",
                          "specialized_report",
                          "guidance",
                        ].includes(item.purposeTemplate.kind),
                    )
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.title}
                        {!item.purposeTemplate && item.category === "Documento"
                          ? " (registro interno)"
                          : ""}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
            {adding === "template" && (
              <p className="text-xs text-clinical-muted">
                Para certificados e solicitações de exame, use os formulários específicos nas
                Condutas.
              </p>
            )}
            <Field label="Título do documento">
              <Input
                required
                value={title}
                maxLength={200}
                disabled={!!templates.data?.find((item) => item.id === templateId)?.purposeTemplate}
                onChange={(event) => {
                  requestId.current = crypto.randomUUID();
                  setTitle(event.target.value);
                }}
              />
            </Field>
            {(documentAction.error || (adding === "template" && templates.error)) && (
              <p role="alert">{documentAction.error?.message ?? templates.error?.message}</p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setAdding(null)}
                disabled={documentAction.isPending}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={
                  documentAction.isPending ||
                  !title.trim() ||
                  (adding === "template" && !templateId)
                }
              >
                Criar documento
              </Button>
            </div>
          </form>
        </dialog>
      )}
      {printing && (
        <PrintPreviewModal
          patient={patient}
          documents={signedDocs}
          close={() => setPrinting(false)}
        />
      )}
    </div>
  );
}

const workspaceDialog =
  "m-auto max-h-[90dvh] w-[min(94vw,34rem)] overflow-auto rounded-xl border border-clinical-border bg-clinical-surface p-5 text-clinical-text shadow-xl backdrop:bg-black/55";

function openWorkspaceDialog(dialog: HTMLDialogElement | null) {
  if (dialog && !dialog.open) dialog.showModal();
}
