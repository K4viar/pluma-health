import { ClosedPrivateDrafts } from "./closed-private-drafts";
import { Link } from "@tanstack/react-router";
import { SignedPdfActions } from "../signed-pdf-actions";
import { VidaasSigningPanel } from "../vidaas-signing-panel";
import type { RxSuggestionContext } from "@pluma/client-runtime/rx-library";
import { encounterProposalGenerationLabel } from "@pluma/client-runtime";
import {
  clinicalTemplateFields,
  countClinicalTemplateFields,
  hasClinicalTemplatePolicy,
  richTextToPlainText,
} from "@pluma/shared/rich-text";
import { fillClinicalTemplateField } from "@pluma/client-runtime/template-sections";
import { listLibraryTemplates } from "../../lib/api/library";
import {
  matchesConsultationAiGrant,
  consultationAiPreferenceOptions,
  consultationAllowsAi,
  type Consultation,
  type ConsultationAiPreference,
} from "@pluma/contracts/consultation";
import type { EncounterDocument } from "@pluma/contracts/clinical/encounter-documents";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { DropdownMenu, DropdownMenuItem, useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Editor } from "@tiptap/react";
import {
  CheckCircle2,
  MessageSquare,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useImperativeHandle,
  useLayoutEffect,
  type Ref,
  type ComponentProps,
} from "react";
import {
  ActivityIcon,
  Badge,
  Button,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { improveDocumentWithAssistant } from "../../lib/api/assistant";
import type {
  listCertificates,
  listConsultations,
  listExamRequests,
  listPatientDocuments,
  listPrescriptions,
  listVitalSigns,
} from "../../lib/api";
import {
  clinicalApi,
  getConsultation,
  getEncounterDraft,
  getSession,
  queryKeys,
  reopenConsultation,
  updateConsultation,
} from "../../lib/api";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { ClinicalEditor, flushClinicalEditor } from "../../components/clinical-editor";
import { ConfirmDialog, useConfirmDialog } from "../../components/confirm-dialog";
import {
  createEncounterDocument,
  deleteEncounterDocument,
  listEncounterDocuments,
  restoreEncounterDocument,
  updateEncounterDocument,
} from "../../lib/api/encounter-documents";
import { DesktopAudioBar } from "../encounters/desktop-audio-bar";
import { useReportActiveEncounter } from "../../lib/active-encounter-sync";
import {
  buildSignedEncounterDocuments,
  SignedDocumentsHandoverBar,
} from "../encounters/patient-document-share";
import { PrintPreviewModal } from "../encounters/print-preview-modal";
import { CertificatePrint, ExamRequestPrint, PrescriptionPrint } from "../print-page";
import { useAccessScope } from "../../lib/access-scope";
import {
  buildClinicalEditorVariables,
  buildClinicalVariableMap,
  resolveTemplateVariables,
} from "../../lib/template-variables";
import { CertificatePanel } from "./certificate-panel";
import {
  ClinicalTemplatePicker,
  ConsultationPanel,
  type EncounterNoteActions,
} from "./consultation-panel";
import { EncounterAudioReviewControl, useEncounterAudioReview } from "./encounter-audio-review";
import { EncounterAiSidebar } from "./encounter-ai-sidebar";
import { EncounterTranscripts, useEncounterLive } from "./encounter-live";
import { ExamRequestPanel } from "./exam-request-panel";
import { formatDate, formatDateTime } from "./helpers";
import { LabsPanel } from "./labs-panel";
import { PrescriptionPanel, type IncomingRxDraft } from "./prescription-panel";
import type { RxDraftApplication } from "./rx-library";
import { RecordList } from "./record-list";
import { VitalsPanel } from "./vitals-panel";
import type { Patient } from "./types";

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
  const [incomingRxDraft, setIncomingRxDraft] = useState<IncomingRxDraft | null>(null);
  const rxDraftNonce = useRef(0);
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
  const applyReferenceRxDraft = (application: RxDraftApplication) => {
    rxDraftNonce.current += 1;
    setIncomingRxDraft({ ...application, nonce: rxDraftNonce.current });
    setDock("conduct");
    setConduct("Receitas");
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
  const documentAction = useMutation({
    mutationFn: async (action: { kind: "create" } | { kind: "trash" | "restore"; id: string }) => {
      if (action.kind === "restore") return restoreEncounterDocument(active.id, action.id);
      if (action.kind === "trash") return deleteEncounterDocument(active.id, action.id);
      const template = templates.data?.find(({ id }) => id === templateId);
      if (adding === "template" && !template) throw new Error("Selecione um modelo.");
      return createEncounterDocument(active.id, {
        title: title.trim(),
        requestId: requestId.current,
        kind: template ? "custom" : "blank",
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
  const printItems = encounterPrintItems(
    patient,
    active,
    documents.data?.documents ?? [],
    linkedPrescriptions,
    linkedExamRequests,
    linkedCertificates,
  );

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
            <Badge tone="blue">
              {active.modality === "telemedicine" ? "Telemedicina" : "Presencial"}
            </Badge>
            <span className="text-xs text-clinical-muted">
              Em andamento ·{" "}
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
            <Printer size={14} /> Assinar e imprimir
          </Button>
        </div>
      </header>

      <nav
        aria-label="Etapas do atendimento"
        className="sticky top-11 z-[6] flex flex-wrap items-center gap-1 rounded-md border border-clinical-border bg-clinical-surface p-1 lg:top-28"
      >
        {canWrite && aiAllowed && (
          <a
            href="#encounter-recording"
            className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-clinical-primary focus-visible:outline-2"
          >
            Gravação
          </a>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            if (tab.kind === "evolution" || (await selectTab({ kind: "evolution" })))
              requestAnimationFrame(() => reveal(evolutionRef.current));
          }}
        >
          Evolução
        </Button>
        {canWrite && aiAllowed && (
          <Button
            size="sm"
            variant={generation === "ready" || generation === "partial" ? "secondary" : "ghost"}
            onClick={() => openTools("ai")}
          >
            <Sparkles size={14} /> Revisar propostas
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => openTools("conduct")}>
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
        {canWrite && aiAllowed && (recording || generation) && (
          <output
            data-testid="encounter-proposal-generation"
            className="px-2 text-xs text-clinical-muted"
          >
            {recording
              ? "Você pode escrever a evolução durante a gravação."
              : generation && encounterProposalGenerationLabel[generation]}
          </output>
        )}
      </nav>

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
      <div className="grid min-w-0 items-start gap-2.5 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,27rem)]">
        <section
          ref={evolutionRef}
          id="encounter-evolution"
          tabIndex={-1}
          className="min-w-0 scroll-mt-44 lg:scroll-mt-48 rounded-md focus-visible:outline-2"
        >
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1 rounded-t-lg border border-clinical-border bg-clinical-surface p-1 sm:flex-nowrap">
            <div
              className="flex min-w-0 basis-full flex-wrap sm:flex-1"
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
              {tabs.map((item) => (
                <button
                  key={tabKey(item)}
                  type="button"
                  role="tab"
                  id={`${paneId}-${tabKey(item)}`}
                  aria-controls={paneId}
                  aria-selected={tabKey(tab) === tabKey(item)}
                  tabIndex={tabKey(tab) === tabKey(item) ? 0 : -1}
                  className={`min-h-9 max-w-52 break-words rounded-md border-b-2 px-2 py-1.5 text-left text-xs font-medium leading-tight [overflow-wrap:anywhere] transition-[color,border-color,background-color] duration-[var(--motion-duration-fast)] hover:text-clinical-text focus-visible:outline-2 md:text-[13px] ${tabKey(tab) === tabKey(item) ? "border-clinical-primary text-clinical-text" : "border-transparent text-clinical-muted"}`}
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
            {document && (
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
            {tab.kind === "document" && !document && (
              <output className="block">Documento indisponível.</output>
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
              <div aria-label="Registros vinculados" className="flex flex-wrap gap-1">
                <Badge tone="slate">{linkedVitals.length} sinais</Badge>
                <Badge tone="slate">{linkedPrescriptions.length} receitas</Badge>
                <Badge tone="slate">{linkedExamRequests.length} exames</Badge>
                <Badge tone="slate">{linkedCertificates.length} atestados</Badge>
              </div>
            </div>
          </div>
        </section>

        <aside
          ref={toolsRef}
          id="encounter-tools"
          tabIndex={-1}
          aria-label="Ferramentas do atendimento"
          className="grid min-w-0 gap-2 scroll-mt-44 lg:scroll-mt-48 rounded-md focus-visible:outline-2"
        >
          <a
            href="#encounter-evolution"
            className="inline-flex min-h-9 items-center text-xs font-medium text-clinical-primary underline underline-offset-2 focus-visible:outline-2 xl:hidden"
          >
            Voltar ao registro do atendimento
          </a>
          <div className="grid gap-1 rounded-lg border border-clinical-border bg-clinical-surface p-1">
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { id: "transcript", label: "Transcrição" },
                  { id: "ai", label: "Propostas IA" },
                  { id: "conduct", label: "Condutas rápidas" },
                ] as const
              )
                .filter(({ id }) => aiAllowed || id === "conduct")
                .map(({ id, label }) => (
                  <Button
                    key={id}
                    variant={visibleDock === id ? "secondary" : "ghost"}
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
                onApplyScribe={async (proposal) => {
                  if (!(await allowTabChange())) return null;
                  const note = noteActions.current;
                  const current = await getConsultation(active.id).catch(() => undefined);
                  if (
                    !current ||
                    current.consultation.patientId !== patient.id ||
                    !matchesConsultationAiGrant(current.consultation, proposal.aiChoiceAt) ||
                    note !== noteActions.current
                  )
                    return false;
                  const applied = note?.applyScribe(proposal) ?? false;
                  if (applied) {
                    setDocumentDirty(false);
                    setTab({ kind: "evolution" });
                  }
                  return applied;
                }}
                onInsertScore={(summary) => noteActions.current?.insertScore(summary) ?? false}
                onScoreApproved={refreshers.longitudinal}
                onPrescriptionApproved={refreshers.prescriptions}
                clinicalContext={rxSuggestionContext}
                onApplyRxDraft={applyReferenceRxDraft}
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
                    incomingDraft={incomingRxDraft}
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
                  {templates.data?.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Título do documento">
              <Input
                required
                value={title}
                maxLength={200}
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
        <PrintPreviewModal patient={patient} items={printItems} close={() => setPrinting(false)} />
      )}
    </div>
  );
}

const workspaceDialog =
  "m-auto max-h-[90dvh] w-[min(94vw,34rem)] overflow-auto rounded-xl border border-clinical-border bg-clinical-surface p-5 text-clinical-text shadow-xl backdrop:bg-black/55";

function openWorkspaceDialog(dialog: HTMLDialogElement | null) {
  if (dialog && !dialog.open) dialog.showModal();
}

function docFromPlainText(text: string): EncounterDocument["contentJson"] {
  const paragraphs = text
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter(Boolean);
  return {
    type: "doc",
    content: paragraphs.length
      ? paragraphs.map((paragraph) => ({
          type: "paragraph",
          content: [{ type: "text", text: paragraph }],
        }))
      : [{ type: "paragraph" }],
  };
}

function AdditionalDocument({
  consultationId,
  aiAllowed,
  aiChoiceAt,
  consultationDate,
  patient,
  safetyEntries,
  clinician,
  document,
  canWrite,
  onDirty,
  onBusy,
  prepareContext,
  onSaved,
  onTrash,
}: {
  consultationId: string;
  aiAllowed: boolean;
  aiChoiceAt: string | null;
  consultationDate: string;
  patient: Patient;
  safetyEntries: readonly PatientSafetyEntry[];
  clinician: Awaited<ReturnType<typeof getSession>>["user"];
  document: EncounterDocument;
  canWrite: boolean;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  prepareContext?: () => Promise<void>;
  onSaved: () => Promise<void>;
  onTrash: () => void;
}) {
  const [snapshot, setSnapshot] = useState(document);
  const [approvalReason, setApprovalReason] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { toast } = useToast();
  const [title, setTitle] = useState(document.title);
  const [content, setContent] = useState(document.contentJson);
  const [editor, setEditor] = useState<Editor | null>(null);
  const variableContext = { patient, safetyEntries, consultationDate, clinician };
  const editorVariables = buildClinicalEditorVariables(variableContext);
  const [renaming, setRenaming] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  const [assistInstruction, setAssistInstruction] = useState("");
  const allFields = clinicalTemplateFields(content);
  const pendingFields = countClinicalTemplateFields(content);
  const fieldsOnlyTemplate = Boolean(snapshot.templateId) || hasClinicalTemplatePolicy(content);
  const fields = allFields.filter(
    (field) => allFields.filter(({ id }) => id === field.id).length === 1,
  );
  const [fieldId, setFieldId] = useState("");
  const selectedField = fields.find((field) => field.id === fieldId);
  const assist = useMutation({
    mutationFn: async ({
      source,
      field,
      choiceAt,
    }: {
      source: EncounterDocument["contentJson"];
      choiceAt: string | null;
      field?: typeof selectedField;
    }) => {
      if (!aiAllowed) throw new Error("Este atendimento está no modo sem IA.");
      await prepareContext?.();
      return improveDocumentWithAssistant({
        consultationId,
        expectedAiChoiceAt: choiceAt,
        documentTitle: title.trim() || snapshot.title,
        currentText: richTextToPlainText(source),
        instruction: field ? field.instruction : assistInstruction.trim(),
        ...(field && {
          templateField: {
            label: field.label,
            instruction: field.instruction,
            ...(field.kind && { kind: field.kind }),
          },
        }),
        effort: "medium",
      });
    },
  });
  const proposal =
    aiAllowed &&
    assist.variables?.choiceAt === aiChoiceAt &&
    assist.variables.source === content &&
    assist.variables.field?.id === selectedField?.id
      ? assist.data
      : undefined;
  const applyEpoch = useRef<object | null>(null);
  useLayoutEffect(() => {
    applyEpoch.current = {
      content,
      fieldId,
      aiAllowed,
      aiChoiceAt,
      proposal,
      snapshot,
      revision: document.updatedAt,
    };
    return () => {
      applyEpoch.current = null;
    };
  }, [content, fieldId, aiAllowed, aiChoiceAt, proposal, snapshot, document.updatedAt]);
  const save = useMutation({
    mutationFn: ({
      action,
      contentJson,
    }: {
      action?: "certify" | "amend";
      contentJson: EncounterDocument["contentJson"];
    }) =>
      updateEncounterDocument(consultationId, document.id, {
        title: title.trim(),
        contentJson,
        expectedUpdatedAt: snapshot.updatedAt,
        ...(action && { approval: { action, reason: approvalReason.trim() } }),
      }),
    onMutate: () => {
      onBusy(true);
    },
    onSuccess: async ({ document: saved }) => {
      toast({
        title: saved.title === snapshot.title ? "Documento salvo" : "Documento renomeado",
        tone: "success",
      });
      setSnapshot(saved);
      setApprovalReason("");
      setContent(saved.contentJson);
      setTitle(saved.title);
      setDirty(false);
      setRenaming(false);
      await onSaved();
    },
    onSettled: () => {
      onBusy(false);
    },
  });
  const canSave =
    canWrite && !snapshot.certification && dirty && Boolean(title.trim()) && !save.isPending;
  const { mutate: saveMutate } = save;
  const saveDocument = useCallback(
    (action?: "certify" | "amend") => {
      // Flush coalesced editor serialization so Ctrl+S (no blur) saves the
      // latest revision, not the snapshot from before the last keystrokes.
      const flushed = flushClinicalEditor(editor);
      if (flushed) setContent(flushed);
      saveMutate({ ...(action && { action }), contentJson: flushed ?? content });
    },
    [content, editor, saveMutate],
  );
  useEffect(() => {
    const saveActiveDocument = () => {
      if (canSave) saveDocument();
    };
    globalThis.document.addEventListener("pluma-save-consultation", saveActiveDocument);
    return () =>
      globalThis.document.removeEventListener("pluma-save-consultation", saveActiveDocument);
  }, [canSave, saveDocument]);

  const markDirty = () => {
    setDirty(true);
    onDirty(true);
  };
  const reload = () => {
    setSnapshot(document);
    setContent(document.contentJson);
    setTitle(document.title);
    setDirty(false);
    onDirty(false);
    save.reset();
  };
  const blocker = useBlocker({
    shouldBlockFn: () => save.isPending || dirty,
    enableBeforeUnload: dirty || save.isPending,
    withResolver: true,
  });
  return (
    <Panel className="min-w-0 text-clinical-text">
      <SectionHeader
        title={snapshot.title}
        action={
          canWrite && (
            <DropdownMenu
              align="end"
              label="Ações do documento"
              trigger="Ações do documento"
              triggerClassName="min-h-11 px-2 text-sm hover:bg-clinical-surface-subtle"
            >
              <DropdownMenuItem disabled={save.isPending} onClick={() => setRenaming(true)}>
                Renomear
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={save.isPending || Boolean(snapshot.certification)}
                onClick={async () => {
                  if (
                    await confirm({
                      title: "Enviar documento para a lixeira?",
                      description: `Você poderá restaurar "${snapshot.title}" na lixeira de documentos.`,
                      confirmLabel: "Enviar para lixeira",
                      tone: "danger",
                    })
                  )
                    onTrash();
                }}
              >
                Enviar para lixeira
              </DropdownMenuItem>
            </DropdownMenu>
          )
        }
      />

      {confirmDialog}
      <ConfirmDialog
        open={blocker.status === "blocked"}
        title="Sair sem salvar?"
        description="As alterações deste documento ainda não foram salvas."
        confirmLabel="Sair sem salvar"
        tone="danger"
        pending={save.isPending}
        onConfirm={() => {
          if (!save.isPending) blocker.proceed?.();
        }}
        onCancel={() => blocker.reset?.()}
      />

      {renaming && (
        <Field label="Título do documento">
          <Input
            data-dialog-initial-focus
            value={title}
            maxLength={200}
            disabled={save.isPending}
            onChange={(event) => {
              setTitle(event.target.value);
              markDirty();
            }}
          />
        </Field>
      )}
      {canWrite && (
        <div className="mb-2">
          <ClinicalTemplatePicker
            editor={editor}
            context={variableContext}
            disabled={save.isPending}
            label="Aplicar modelo"
            placeholder="Aplicar modelo"
            replacementPrompt="Substituir o conteúdo do documento por este modelo?"
          />
        </div>
      )}
      <ClinicalEditor
        value={content}
        editable={canWrite && !save.isPending}
        allowDictation={aiAllowed}
        variables={editorVariables}
        ariaLabel={snapshot.title}
        onReady={setEditor}
        onChange={(value) => setContent(value)}
        onEdit={() => {
          markDirty();
          if (!richTextToPlainText(content).trim()) flushClinicalEditor(editor);
        }}
      />

      {save.error && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {save.error.message}
        </p>
      )}
      {snapshot.updatedAt !== document.updatedAt && (
        <output className="block text-sm">
          Disponível uma versão mais recente deste documento.
        </output>
      )}
      {canWrite && (
        <div className="mt-2 flex flex-wrap gap-2">
          {!snapshot.certification && (
            <Button disabled={!canSave} onClick={() => saveDocument()}>
              {save.isPending ? (
                <>
                  <ActivityIcon kind="upload" size={16} className="text-current" />
                  <span>Salvando...</span>
                </>
              ) : (
                "Salvar documento"
              )}
            </Button>
          )}
          <div className="grid w-full gap-2">
            <p className="text-sm text-clinical-muted">
              {snapshot.certification
                ? `Versão aprovada ${snapshot.certification.version}. Alterações geram adendo, sem substituir a versão anterior.`
                : "Rascunho. A aprovação registra a versão no histórico assinado do cofre; não equivale a assinatura ICP-Brasil."}
            </p>
            <Field
              label={
                snapshot.certification ? "Justificativa do adendo" : "Justificativa da aprovação"
              }
            >
              <Textarea
                value={approvalReason}
                maxLength={500}
                onChange={(e) => setApprovalReason(e.target.value)}
              />
            </Field>
            <Button
              disabled={
                save.isPending ||
                !title.trim() ||
                !richTextToPlainText(content).trim() ||
                pendingFields > 0 ||
                approvalReason.trim().length < 5 ||
                (Boolean(snapshot.certification) && !dirty)
              }
              onClick={() => saveDocument(snapshot.certification ? "amend" : "certify")}
            >
              {snapshot.certification ? "Aprovar adendo" : "Aprovar versão final"}
            </Button>
          </div>
          {pendingFields > 0 && (
            <p className="text-sm text-clinical-muted">
              Preencha ou remova os campos IA pendentes antes de aprovar o documento.
            </p>
          )}
          {aiAllowed && (fields.length > 0 || !fieldsOnlyTemplate) && (
            <Button
              type="button"
              variant="secondary"
              disabled={save.isPending}
              onClick={() => {
                setAssistOpen(!assistOpen);
                assist.reset();
              }}
            >
              <Sparkles size={15} />{" "}
              {assistOpen
                ? "Fechar revisão IA"
                : fields.length
                  ? "Preencher campo com IA"
                  : "Revisar redação com IA"}
            </Button>
          )}
          {(dirty || snapshot.updatedAt !== document.updatedAt) && (
            <Button variant="secondary" disabled={save.isPending} onClick={reload}>
              Recarregar versão salva
            </Button>
          )}
        </div>
      )}
      {canWrite &&
        snapshot.certification &&
        !dirty &&
        snapshot.updatedAt === document.updatedAt && (
          <VidaasSigningPanel
            key={snapshot.updatedAt}
            kind="encounterDocument"
            sourceId={snapshot.id}
            updatedAt={snapshot.updatedAt}
            patientId={snapshot.patientId}
          />
        )}
      {canWrite && aiAllowed && assistOpen && (fields.length > 0 || !fieldsOnlyTemplate) && (
        <div className="mt-3 grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3">
          {fields.length ? (
            <Field label="Campo a preencher">
              <Select
                value={fieldId}
                onChange={(event) => {
                  setFieldId(event.target.value);
                  assist.reset();
                }}
              >
                <option value="">Selecione o campo</option>
                {fields.map((field) => (
                  <option key={field.id} value={field.id}>
                    {field.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Instrução de revisão (somente proposta; exige aprovação manual)">
              <Textarea
                value={assistInstruction}
                maxLength={1000}
                placeholder="Ex.: Organizar em parágrafos objetivos sem alterar fatos clínicos."
                onChange={(event) => setAssistInstruction(event.target.value)}
              />
            </Field>
          )}
          {selectedField && (
            <p className="text-sm text-clinical-muted">{selectedField.instruction}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={
                assist.isPending ||
                (fields.length
                  ? !selectedField
                  : !assistInstruction.trim() || !richTextToPlainText(content).trim())
              }
              onClick={() =>
                assist.mutate({
                  choiceAt: aiChoiceAt,
                  source: flushClinicalEditor(editor) ?? content,
                  ...(selectedField && { field: selectedField }),
                })
              }
            >
              {assist.isPending ? (
                <>
                  <ActivityIcon kind="edit" size={16} />
                  <span>Gerando proposta...</span>
                </>
              ) : (
                "Gerar proposta"
              )}
            </Button>
          </div>
          {assist.error && (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {assist.error.message}
            </p>
          )}
          {proposal && (
            <div className="grid gap-2 rounded-lg border border-clinical-border bg-clinical-surface p-3 text-sm">
              <p className="font-semibold">Proposta para revisão clínica</p>
              <p className="text-clinical-muted">{proposal.summary}</p>
              {proposal.fieldStatus && proposal.fieldStatus !== "filled" ? (
                <p className="text-sm text-clinical-muted">
                  Campo mantido pendente: revise a informação clínica antes de preencher.
                </p>
              ) : (
                <p className="whitespace-pre-wrap">{proposal.proposedText}</p>
              )}
              {proposal.citations.map((citation) => (
                <p
                  key={citation.sourceKind + citation.sourceId + citation.excerpt}
                  className="text-xs text-clinical-muted"
                >
                  {citation.title}: {citation.excerpt}
                </p>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={Boolean(selectedField && proposal.fieldStatus !== "filled")}
                  onClick={async () => {
                    if (selectedField && proposal.fieldStatus !== "filled") return;
                    const epoch = applyEpoch.current;
                    const current = await getConsultation(consultationId).catch(() => undefined);
                    if (
                      !current ||
                      current.consultation.patientId !== patient.id ||
                      !matchesConsultationAiGrant(
                        current.consultation,
                        assist.variables?.choiceAt,
                      ) ||
                      epoch !== applyEpoch.current ||
                      flushClinicalEditor(editor)
                    ) {
                      toast({
                        title:
                          "Não foi possível confirmar a proposta para este atendimento. Gere uma nova proposta.",
                        tone: "warning",
                      });
                      return;
                    }
                    const updated = selectedField
                      ? fillClinicalTemplateField(content, selectedField.id, proposal.proposedText)
                      : docFromPlainText(proposal.proposedText);
                    if (!updated) return;
                    setContent(updated);
                    markDirty();
                    assist.reset();
                    setAssistOpen(false);
                  }}
                >
                  {selectedField ? "Aplicar somente neste campo" : "Aplicar no editor"}
                </Button>
                <Button type="button" variant="secondary" onClick={() => assist.reset()}>
                  Descartar proposta
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function CompletedEncounterPreview({
  encounter,
  patient,
  prescriptions,
  examRequests,
  certificates,
  recordsState,
  patientDocuments,
  canWrite,
  onReopened,
}: { encounter: Consultation; canWrite: boolean; onReopened: () => Promise<void> } & Pick<
  ComponentProps<typeof EncounterWorkspace>,
  | "patient"
  | "prescriptions"
  | "examRequests"
  | "certificates"
  | "recordsState"
  | "patientDocuments"
>) {
  const [printing, setPrinting] = useState(false);
  const consultationPdfs = patientDocuments.filter(
    (document) =>
      document.signedPdf?.sourceKind === "consultation" &&
      document.signedPdf.sourceId === encounter.id,
  );
  const currentPdf = consultationPdfs.find(
    (document) => document.signedPdf?.sourceUpdatedAt === encounter.updatedAt,
  );
  const documents = useQuery({
    queryKey: queryKeys.encounterDocuments(encounter.id),
    queryFn: () => listEncounterDocuments(encounter.id),
  });
  const linkedPrescriptions = prescriptions.filter((item) => item.consultationId === encounter.id);
  const linkedExamRequests = examRequests.filter((item) => item.consultationId === encounter.id);
  const linkedCertificates = certificates.filter((item) => item.consultationId === encounter.id);
  const signedDocuments = buildSignedEncounterDocuments({
    patient,
    prescriptions: linkedPrescriptions,
    examRequests: linkedExamRequests,
    certificates: linkedCertificates,
  });
  const items = encounterPrintItems(
    patient,
    encounter,
    documents.data?.documents ?? [],
    linkedPrescriptions,
    linkedExamRequests,
    linkedCertificates,
  );
  return (
    <Panel>
      <Link
        to="/patients/$patientId"
        params={{ patientId: patient.id }}
        search={{ tab: "consulta" }}
        className="mb-2 inline-flex min-h-9 items-center text-xs font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
      >
        Voltar aos atendimentos
      </Link>
      <SectionHeader
        title={encounter.title}
        description={`Atendimento concluído · ${formatDate(encounter.consultationDate)}`}
        action={
          <Button
            variant="secondary"
            disabled={!documents.isSuccess || recordsState !== "ready"}
            onClick={() => setPrinting(true)}
          >
            <Printer size={16} />{" "}
            {currentPdf ? "Imprimir cópia em papel (sem validade digital)" : "Prévia de impressão"}
          </Button>
        }
      />

      {canWrite && <ClosedPrivateDrafts key={encounter.id} encounter={encounter} />}
      {consultationPdfs.map(
        (document) =>
          document.signedPdf && (
            <div
              key={document.id}
              className="my-3 grid gap-2 rounded-lg border border-clinical-border p-3"
            >
              <p className="font-semibold">
                {document.id === currentPdf?.id
                  ? "Consulta assinada · ICP-Brasil (PAdES)"
                  : "Versão anterior assinada · ICP-Brasil (PAdES)"}
              </p>
              <SignedPdfActions documentId={document.id} sha256={document.signedPdf.sha256} />
            </div>
          ),
      )}
      {canWrite && recordsState === "ready" && !currentPdf && (
        <VidaasSigningPanel
          key={encounter.updatedAt}
          kind="consultation"
          sourceId={encounter.id}
          updatedAt={encounter.updatedAt}
          patientId={patient.id}
        />
      )}

      {signedDocuments.length > 0 ? (
        <div className="mb-4">
          <SignedDocumentsHandoverBar
            patientName={patient.fullName}
            documents={signedDocuments}
            onOpenPrint={
              documents.isSuccess && recordsState === "ready" ? () => setPrinting(true) : undefined
            }
          />
        </div>
      ) : null}

      {items.map((item) => (
        <div key={item.id} className="border-t border-clinical-border">
          {item.body}
        </div>
      ))}
      {documents.error && <p role="alert">{documents.error.message}</p>}
      {canWrite && (
        <ReopenEncounterControls
          id={encounter.id}
          updatedAt={encounter.updatedAt}
          onSaved={onReopened}
        />
      )}
      {printing && (
        <PrintPreviewModal patient={patient} items={items} close={() => setPrinting(false)} />
      )}
    </Panel>
  );
}

const richText = (html: string) => (
  <div
    className="clinical-content [&_a]:underline [&_ol]:list-decimal [&_ul]:list-disc [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:p-2"
    dangerouslySetInnerHTML={{ __html: html }}
  />
);

function encounterPrintItems(
  patient: Patient,
  encounter: Consultation,
  documents: readonly EncounterDocument[],
  prescriptions: ComponentProps<typeof EncounterWorkspace>["prescriptions"],
  exams: ComponentProps<typeof EncounterWorkspace>["examRequests"],
  certificates: ComponentProps<typeof EncounterWorkspace>["certificates"],
) {
  const shareableById = new Map(
    buildSignedEncounterDocuments({
      patient,
      prescriptions,
      examRequests: exams,
      certificates,
      documents,
    }).map((item) => [item.id, item]),
  );
  return [
    {
      id: encounter.id,
      title: "Evolução principal",
      shareable: {
        id: encounter.id,
        patientId: patient.id,
        updatedAt: encounter.updatedAt,
        kind: "consultation" as const,
        title: "Evolução principal",
        signedAt: encounter.updatedAt,
        signatureLabel: "Registro clínico",
        plainText: "",
      },
      body: (
        <section className="grid gap-2 py-4 text-sm">
          <h2 className="text-lg font-semibold">Evolução principal</h2>
          <p>
            {encounter.title} · {formatDate(encounter.consultationDate)}
          </p>
          {[
            ["Motivo", encounter.reasonForEncounter],
            ["Avaliação", encounter.assessment],
            ["Conduta", encounter.plan],
          ].map(
            ([label, value]) =>
              value && (
                <p key={label} className="whitespace-pre-wrap">
                  <strong>{label}: </strong>
                  {value}
                </p>
              ),
          )}
          {richText(encounter.renderedHtml)}
        </section>
      ),
    },
    ...documents.map((document) => ({
      id: document.id,
      title: document.title,
      shareable: shareableById.get(document.id),
      body: (
        <section className="py-4">
          <h2 className="text-lg font-semibold">{document.title}</h2>
          {richText(document.renderedHtml)}
        </section>
      ),
    })),
    ...prescriptions.map((prescription, index) => ({
      id: prescription.id,
      title: `Receita ${index + 1}`,
      shareable: shareableById.get(prescription.id),
      body: <PrescriptionPrint prescription={prescription} />,
    })),
    ...exams.map((examRequest, index) => ({
      id: examRequest.id,
      title: `Solicitação de exames ${index + 1}`,
      shareable: shareableById.get(examRequest.id),
      body: <ExamRequestPrint examRequest={examRequest} />,
    })),
    ...certificates.map((certificate, index) => ({
      id: certificate.id,
      title: `Atestado ${index + 1}`,
      shareable: shareableById.get(certificate.id),
      body: <CertificatePrint certificate={certificate} />,
    })),
  ];
}

function ClosedEncounterWorkspace({
  canWrite,
  patient,
  completed,
  prescriptions,
  examRequests,
  certificates,
  startPending,
  startError,
  onStart,
  onSaved,
}: {
  canWrite: boolean;
  patient: Patient;
  completed: Consultation[];
  prescriptions: ComponentProps<typeof EncounterWorkspace>["prescriptions"];
  examRequests: ComponentProps<typeof EncounterWorkspace>["examRequests"];
  certificates: ComponentProps<typeof EncounterWorkspace>["certificates"];
  startPending: boolean;
  startError: Error | null;
  onStart: () => void;
  onSaved: () => Promise<void>;
}) {
  const [printingEncounter, setPrintingEncounter] = useState<Consultation | null>(null);
  const latestCompleted = completed[0];
  const latestSignedDocs = latestCompleted
    ? buildSignedEncounterDocuments({
        patient,
        prescriptions: prescriptions.filter((item) => item.consultationId === latestCompleted.id),
        examRequests: examRequests.filter((item) => item.consultationId === latestCompleted.id),
        certificates: certificates.filter((item) => item.consultationId === latestCompleted.id),
      })
    : [];
  return (
    <div className="grid gap-4">
      {latestCompleted && latestSignedDocs.length > 0 ? (
        <SignedDocumentsHandoverBar
          patientName={patient.fullName}
          documents={latestSignedDocs}
          title={`Documentos emitidos · ${latestCompleted.title}`}
          onOpenPrint={() => setPrintingEncounter(latestCompleted)}
        />
      ) : null}

      <Panel>
        <SectionHeader
          title="Nenhum atendimento em andamento"
          description={
            canWrite
              ? "Inicie para manter evolução, sinais e documentos na mesma jornada."
              : "Modo somente leitura."
          }
          action={
            canWrite ? (
              <Button disabled={startPending} onClick={onStart}>
                <Play size={16} />
                {startPending ? "Iniciando..." : "Iniciar atendimento"}
              </Button>
            ) : null
          }
        />

        {startError ? (
          <p className="text-sm text-clinical-danger-ink" role="alert">
            {startError.message}
          </p>
        ) : null}
      </Panel>

      <RecordList
        title="Atendimentos concluídos"
        empty="Nenhum atendimento concluído."
        items={completed.map((consultation) => {
          const encounterSignedDocs = buildSignedEncounterDocuments({
            patient,
            prescriptions: prescriptions.filter((item) => item.consultationId === consultation.id),
            examRequests: examRequests.filter((item) => item.consultationId === consultation.id),
            certificates: certificates.filter((item) => item.consultationId === consultation.id),
          });
          return {
            id: consultation.id,
            title: consultation.title,
            subtitle: `${formatDate(consultation.consultationDate)} · concluído em ${consultation.completedAt ? formatDateTime(consultation.completedAt) : "data não registrada"}`,
            body: (
              <div className="grid gap-3">
                <div className="grid gap-1 text-sm text-clinical-text">
                  <p>
                    <strong>Motivo:</strong> {consultation.reasonForEncounter || "não registrado"}
                  </p>
                  <p>
                    <strong>Avaliação:</strong> {consultation.assessment || "não registrada"}
                  </p>
                  {consultation.aiPreference && (
                    <p>
                      <strong>Uso de IA:</strong>{" "}
                      {
                        consultationAiPreferenceOptions.find(
                          ([value]) => value === consultation.aiPreference,
                        )?.[1]
                      }
                    </p>
                  )}
                  {consultation.aiDecisionSupportNote && (
                    <p>
                      <strong>Apoio da IA:</strong> {consultation.aiDecisionSupportNote}
                    </p>
                  )}
                  <p>
                    <strong>Conduta:</strong> {consultation.plan || "não registrada"}
                  </p>
                </div>
                {encounterSignedDocs.length > 0 && consultation.id !== latestCompleted?.id ? (
                  <SignedDocumentsHandoverBar
                    patientName={patient.fullName}
                    documents={encounterSignedDocs}
                    title="Documentos emitidos neste atendimento"
                    onOpenPrint={() => setPrintingEncounter(consultation)}
                  />
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to="/patients/$patientId"
                    params={{ patientId: patient.id }}
                    search={{ tab: "consulta", encounterId: consultation.id }}
                    className="inline-flex min-h-9 items-center text-sm font-medium text-clinical-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-clinical-primary"
                  >
                    Abrir registro do atendimento
                  </Link>
                  {canWrite && (
                    <ReopenEncounterControls
                      id={consultation.id}
                      updatedAt={consultation.updatedAt}
                      onSaved={onSaved}
                    />
                  )}
                </div>
              </div>
            ),
          };
        })}
      />

      {printingEncounter ? (
        <PrintPreviewModal
          patient={patient}
          items={encounterPrintItems(
            patient,
            printingEncounter,
            [],
            prescriptions.filter((item) => item.consultationId === printingEncounter.id),
            examRequests.filter((item) => item.consultationId === printingEncounter.id),
            certificates.filter((item) => item.consultationId === printingEncounter.id),
          )}
          close={() => setPrintingEncounter(null)}
        />
      ) : null}
    </div>
  );
}

function ReopenEncounterControls({
  id,
  updatedAt,
  onSaved,
}: {
  id: string;
  updatedAt: string;
  onSaved: () => Promise<void>;
}) {
  const [reviewed, setReviewed] = useState<{ id: string; updatedAt: string } | null>(null);
  const [reason, setReason] = useState("");
  const reviewCurrent = reviewed !== null && reviewed.id === id && reviewed.updatedAt === updatedAt;
  const reopen = useMutation({
    mutationFn: (input: { id: string; expectedUpdatedAt: string; reason: string }) =>
      reopenConsultation(input.id, {
        expectedUpdatedAt: input.expectedUpdatedAt,
        reason: input.reason,
      }),
    onError: () => onSaved(),
    onSuccess: async () => {
      setReviewed(null);
      setReason("");
      await onSaved();
    },
  });
  if (reviewed === null)
    return (
      <Button variant="secondary" onClick={() => setReviewed({ id, updatedAt })}>
        <RotateCcw size={16} /> Reabrir com auditoria
      </Button>
    );

  return (
    <form
      className="grid gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (reviewCurrent && reason.trim().length >= 3)
          reopen.mutate({
            id: reviewed.id,
            expectedUpdatedAt: reviewed.updatedAt,
            reason: reason.trim(),
          });
      }}
    >
      <Field label="Motivo da reabertura">
        <Input
          minLength={3}
          maxLength={500}
          required
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
      {!reviewCurrent && (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          O atendimento mudou. Cancele e revise o registro atualizado antes de reabrir.
        </p>
      )}
      {reopen.error && (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          {reopen.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={!reviewCurrent || reason.trim().length < 3 || reopen.isPending}
        >
          Reabrir
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={reopen.isPending}
          onClick={() => {
            setReviewed(null);
            setReason("");
            reopen.reset();
          }}
        >
          Cancelar
        </Button>
      </div>
    </form>
  );
}
