import { ExamTrackingPanel } from "./exam-tracking-panel";
import {
  documentReuseSourceSchema,
  type DocumentReuseSource,
} from "@pluma/contracts/clinical/document-review";
import { useToast } from "@pluma/ui";
import type { CreateExamRequestInput } from "@pluma/contracts/exam-request";
import { listLibraryTemplates } from "../../lib/api/library";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import {
  examRequestPurposeSchema,
  emptyExamRequestPurpose,
  type ExamRequestPurpose,
  type ExamRequestDocumentContent,
} from "@pluma/contracts/clinical/document-purpose";
import type { DocumentTarget } from "@pluma/contracts/clinical/document-review";
import { initialReviewOptions, reviewOptionsError } from "@pluma/client-runtime/document-review-ui";
import { DiagnosisDisclosureFields, MinimumNecessary } from "./document-purpose-fields";
import { CanonicalDocumentReview, DocumentReviewOptions } from "./document-review-ui";
import { usePurposeReview } from "./use-purpose-review";
import { FilePenLine, FilePlus2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  Button,
  Field,
  Input,
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import type { listExamRequests, listPatientDocuments } from "../../lib/api";
import { queryKeys } from "../../lib/api";
import { amendmentTargetError, requireAmendmentTarget } from "./amendment-target";
import { EmissionReviewDialog } from "./emission-review-dialog";
import { formatDateTime } from "./helpers";
import { PatientDocumentsPanel } from "./patient-documents-panel";
import { DocumentDeliveryToggle, RecordList } from "./record-list";
import { focusClinicalSection, SectionJump } from "./section-anchor";
import type { Patient } from "./types";
import { clinicalFormDraftLabel, useClinicalFormDraft } from "./use-clinical-form-draft";

const isExamPurpose = Schema.is(examRequestPurposeSchema);
type ExamRequests = Awaited<ReturnType<typeof listExamRequests>>["examRequests"];

export function ExamRequestPanel({
  canWrite,
  patient,
  consultationId = null,
  examRequests,
  patientDocuments,
  onSaved,
  showHistory = true,
  showDocuments = true,
}: {
  canWrite: boolean;
  patient: Patient;
  consultationId?: string | null;
  examRequests: ExamRequests;
  patientDocuments: Awaited<ReturnType<typeof listPatientDocuments>>["patientDocuments"];
  onSaved: () => Promise<void>;
  showHistory?: boolean;
  showDocuments?: boolean;
}) {
  const { toast } = useToast();
  const client = useQueryClient();
  const library = useQuery({
    queryKey: [...queryKeys.clinicalLibraryRoot, "templates"],
    queryFn: () => listLibraryTemplates(),
    enabled: canWrite,
  });
  const editorHeading = useRef<HTMLDivElement>(null);
  const examsInput = useRef<HTMLInputElement>(null);
  const [requestId, setRequestId] = useState<string>(() => crypto.randomUUID());
  const [recordConsultationId, setRecordConsultationId] = useState<string | null>(consultationId);
  const [exams, setExams] = useState("");
  const [clinicalIndication, setClinicalIndication] = useState("");
  const [notes, setNotes] = useState("");
  const [outsideEncounterReason, setOutsideEncounterReason] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reuseSource, setReuseSource] = useState<DocumentReuseSource | null>(null);
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);
  const [editingUpdatedAt, setEditingUpdatedAt] = useState<string | null>(null);
  const [editingSourceHead, setEditingSourceHead] = useState<string | null>(null);
  const [purpose, setPurpose] = useState<ExamRequestPurpose>(emptyExamRequestPurpose);
  const [options, setOptions] = useState(initialReviewOptions);
  const amendmentError = amendmentTargetError(
    examRequests,
    patient.id,
    editingId,
    editingUpdatedAt,
  );
  const formDraft = useClinicalFormDraft({
    consultationId: canWrite ? consultationId : null,
    formType: "examRequest",
    value: {
      requestId,
      recordConsultationId,
      exams,
      clinicalIndication,
      notes,
      outsideEncounterReason,
      editingId,
      editingUpdatedAt,
      copiedFrom,
      reuseSource,
      purpose,
      editingSourceHead,
    },
    onRestore: (payload) => {
      const target = examRequests.find(
        (item) =>
          item.patientId === patient.id &&
          item.id === payload.editingId &&
          item.updatedAt === payload.editingUpdatedAt,
      );
      if (typeof payload.requestId === "string") setRequestId(payload.requestId);
      if (typeof payload.exams === "string") setExams(payload.exams);
      if (typeof payload.clinicalIndication === "string") {
        setClinicalIndication(payload.clinicalIndication);
      }
      if (typeof payload.notes === "string") setNotes(payload.notes);
      if (target) setOutsideEncounterReason(target.outsideEncounterReason ?? "");
      else if (typeof payload.outsideEncounterReason === "string") {
        setOutsideEncounterReason(payload.outsideEncounterReason);
      }
      setEditingUpdatedAt(
        typeof payload.editingUpdatedAt === "string" ? payload.editingUpdatedAt : null,
      );
      setEditingId(typeof payload.editingId === "string" ? payload.editingId : null);
      setReuseSource(
        payload.reuseSource == null
          ? null
          : Schema.decodeUnknownSync(documentReuseSourceSchema)(payload.reuseSource),
      );
      setCopiedFrom(typeof payload.copiedFrom === "string" ? payload.copiedFrom : null);
      if (payload.purpose !== undefined && !isExamPurpose(payload.purpose))
        throw new Error("Este rascunho contém uma finalidade não reconhecida.");
      setPurpose(isExamPurpose(payload.purpose) ? payload.purpose : emptyExamRequestPurpose);
      setEditingSourceHead(
        typeof payload.editingSourceHead === "string" ? payload.editingSourceHead : null,
      );
      setOptions(initialReviewOptions());
      setRecordConsultationId(
        target
          ? target.consultationId
          : typeof payload.recordConsultationId === "string" ||
              payload.recordConsultationId === null
            ? payload.recordConsultationId
            : consultationId,
      );
    },
  });
  const groups = {
    "Check-up": ["Hemograma", "Glicemia", "Creatinina", "TGO", "TGP", "Lipidograma"],
    Metabólico: ["HbA1c", "Glicemia", "Insulina", "TSH", "Lipidograma"],
    Cardio: ["ECG", "Ecocardiograma", "Holter 24h", "MAPA"],
    Tireoide: ["TSH", "T4 livre", "Anti-TPO"],
  };
  const requestedExams = useMemo(
    () =>
      exams
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    [exams],
  );
  const input: CreateExamRequestInput = {
    requestId,
    patientId: patient.id,
    consultationId: recordConsultationId,
    outsideEncounterReason: recordConsultationId ? null : outsideEncounterReason || null,
    requestedExams,
    clinicalIndication,
    notes,
  };
  const editorScope = { patientId: patient.id, consultationId };
  const verifyAmendment = (id: string, updatedAt: string | null) => {
    formDraft.assertCurrent(editorScope);
    const latest = client.getQueryState<Awaited<ReturnType<typeof listExamRequests>>>(
      queryKeys.examRequests(patient.id),
    );
    return requireAmendmentTarget(
      latest?.status === "success" && !latest.isInvalidated ? latest.data?.examRequests : undefined,
      patient.id,
      id,
      updatedAt,
    );
  };
  const target: DocumentTarget | null = editingId
    ? editingUpdatedAt && editingSourceHead
      ? {
          operation: "amend",
          id: editingId,
          expectedUpdatedAt: editingUpdatedAt,
          expectedSourceHead: editingSourceHead,
        }
      : null
    : { operation: "create" };
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const content: ExamRequestDocumentContent = {
    kind: "examRequest",
    purpose,
    requestedExams,
    clinicalIndication,
    notes,
    outsideEncounterReason: input.outsideEncounterReason,
  };
  const review = usePurposeReview({
    draft: formDraft,
    editor: editorScope,
    target,
    ...(reuseSource && { reuseSource }),
    content,
    options,
    subject,
    verifyTarget: () => {
      if (editingId) {
        verifyAmendment(editingId, editingUpdatedAt);
        const latest = client
          .getQueryData<Awaited<ReturnType<typeof listExamRequests>>>(
            queryKeys.examRequests(patient.id),
          )
          ?.examRequests.find((item) => item.id === editingId);
        if (!editingSourceHead || latest?.sourceHead !== editingSourceHead)
          throw new Error("A revisão da solicitação mudou. Reabra o documento.");
      } else formDraft.assertCurrent(input);
    },
    onConfirmed: async (token, revision) => {
      const nextRequestId = crypto.randomUUID();
      const next = {
        requestId: nextRequestId,
        recordConsultationId: consultationId,
        exams: "",
        clinicalIndication: "",
        notes: "",
        outsideEncounterReason: "",
        editingId: null,
        editingUpdatedAt: null,
        copiedFrom: null,
        reuseSource: null,
        purpose: emptyExamRequestPurpose,
        editingSourceHead: null,
      };
      if (formDraft.consumeReviewed(next, token, revision)) {
        setRequestId(nextRequestId);
        setRecordConsultationId(consultationId);
        setExams("");
        setClinicalIndication("");
        setNotes("");
        setOutsideEncounterReason("");
        setEditingId(null);
        setEditingUpdatedAt(null);
        setEditingSourceHead(null);
        setCopiedFrom(null);
        setReuseSource(null);
        setPurpose(emptyExamRequestPurpose);
        setOptions(initialReviewOptions());
        toast({
          title: editingId
            ? "Solicitação de exames atualizada."
            : "Solicitação de exames registrada.",
          tone: "success",
        });
      }
      await onSaved();
    },
  });
  const reviewError = reviewOptionsError(options, subject);
  const resetMinimization = () =>
    setPurpose((current) => ({ ...current, minimumNecessaryConfirmed: false }));
  const addExamGroup = (values: string[]) => {
    setExams([...new Set([...requestedExams, ...values])].join(", "));
    resetMinimization();
    examsInput.current?.focus();
  };

  const beginEditing = (examRequest: ExamRequests[number]) => {
    setEditingId(examRequest.id);
    setEditingUpdatedAt(examRequest.updatedAt);
    setEditingSourceHead(examRequest.sourceHead ?? null);
    setPurpose(emptyExamRequestPurpose);
    setOptions(initialReviewOptions());
    setRecordConsultationId(examRequest.consultationId);
    setCopiedFrom(null);
    setReuseSource(null);
    setExams(examRequest.requestedExams.join(", "));
    setClinicalIndication(examRequest.clinicalIndication);
    setNotes(examRequest.notes);
    setOutsideEncounterReason(examRequest.outsideEncounterReason ?? "");
    focusClinicalSection(editorHeading.current);
  };

  if (canWrite && consultationId && !formDraft.ready) {
    return (
      <Panel>
        <p
          className={
            formDraft.error ? "text-sm text-clinical-danger-ink" : "text-sm text-clinical-muted"
          }
          role={formDraft.error ? "alert" : "status"}
        >
          {formDraft.error ?? "Recuperando rascunho criptografado dos exames..."}
        </p>
        {formDraft.error ? (
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => void formDraft.retry().catch(() => undefined)}
          >
            Tentar novamente
          </Button>
        ) : null}
      </Panel>
    );
  }

  return (
    <Panel>
      {formDraft.discardDialog}
      {canWrite && !consultationId && (
        <p className="print:hidden text-xs text-clinical-muted">
          Fora de atendimento: o formulário só fica salvo após a confirmação do registro.
        </p>
      )}
      <div
        ref={editorHeading}
        tabIndex={-1}
        className="scroll-mt-36 rounded-md focus-visible:outline-2 focus-visible:outline-clinical-primary"
      >
        <SectionHeader
          title="Exames"
          action={
            showHistory && !consultationId ? (
              <SectionJump id="exam-requests-history">
                Ver solicitações anteriores ({examRequests.length})
              </SectionJump>
            ) : undefined
          }
        />
      </div>
      {canWrite ? (
        <>
          <div className="grid min-h-16 content-start gap-2 pb-3">
            {editingId ? (
              <div className="rounded-md border border-clinical-info/35 bg-clinical-info-surface p-3 text-sm text-clinical-info-ink">
                Editando uma solicitação emitida. A alteração criará uma revisão auditável.
              </div>
            ) : null}
            {copiedFrom ? (
              <div className="rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink">
                Dados copiados da solicitação de {copiedFrom}. Revise indicação e exames.
              </div>
            ) : null}
            {consultationId ? (
              <output className="block text-xs text-clinical-muted">
                {clinicalFormDraftLabel(formDraft.status)}
              </output>
            ) : null}
            {formDraft.error ? (
              <div
                className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink"
                role="alert"
              >
                <p>{formDraft.error}</p>
                <Button
                  className="mt-2"
                  variant="secondary"
                  onClick={() => void formDraft.retry().catch(() => undefined)}
                >
                  Tentar proteger novamente
                </Button>
              </div>
            ) : null}
          </div>
          <div className="grid gap-3">
            <div className="grid gap-3">
              <div className="flex flex-wrap gap-2">
                {library.data?.flatMap((t) => {
                  const preset = t.workflow;
                  return preset?.kind === "exam_request" && !t.purposeTemplate
                    ? [
                        <Button
                          key={t.id}
                          variant="secondary"
                          title={preset.examNames.join(", ")}
                          onClick={() => addExamGroup([...preset.examNames])}
                        >
                          {t.title} · {preset.examNames.join(", ")}
                        </Button>,
                      ]
                    : [];
                })}
                {Object.entries(groups).map(([label, values]) => (
                  <Button key={label} variant="secondary" onClick={() => addExamGroup(values)}>
                    {label}
                  </Button>
                ))}
                {examRequests.length > 0 && (
                  <Field label="Reutilizar exames de uma solicitação">
                    <select
                      className="rounded-md border p-2"
                      value=""
                      disabled={
                        !!(
                          editingId ||
                          exams ||
                          clinicalIndication ||
                          notes ||
                          outsideEncounterReason
                        )
                      }
                      onChange={(event) => {
                        const previous = examRequests.find(
                          (item) => item.id === event.target.value && item.patientId === patient.id,
                        );
                        if (!previous?.sourceHead) return;
                        setPurpose(emptyExamRequestPurpose);
                        setOptions(initialReviewOptions());
                        setRecordConsultationId(consultationId);
                        setCopiedFrom(formatDateTime(previous.createdAt));
                        setReuseSource({
                          kind: "examRequest",
                          sourceId: previous.id,
                          sourceHead: previous.sourceHead,
                        });
                        setRequestId(crypto.randomUUID());
                        setExams(previous.requestedExams.join(", "));
                      }}
                    >
                      <option value="">Selecionar para novo rascunho</option>
                      {examRequests
                        .filter((item) => item.patientId === patient.id && item.sourceHead)
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {formatDateTime(item.createdAt)} · {item.requestedExams.join(", ")}
                          </option>
                        ))}
                    </select>
                  </Field>
                )}
              </div>
              <Field label="Exames solicitados">
                <Input
                  ref={examsInput}
                  value={exams}
                  placeholder="Hemograma, ECG"
                  required
                  onChange={(event) => {
                    setExams(event.target.value);
                    resetMinimization();
                  }}
                />
              </Field>
              <Field label="Indicação clínica">
                <Textarea
                  value={clinicalIndication}
                  maxLength={2000}
                  required
                  onChange={(event) => {
                    setClinicalIndication(event.target.value);
                    resetMinimization();
                  }}
                />
              </Field>
              <Field label="Notas">
                <Textarea
                  className="min-h-12!"
                  value={notes}
                  maxLength={4000}
                  onChange={(event) => {
                    setNotes(event.target.value);
                    resetMinimization();
                  }}
                />
              </Field>
              <DiagnosisDisclosureFields
                value={purpose.diagnosisDisclosure}
                onChange={(diagnosisDisclosure) =>
                  setPurpose({ ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false })
                }
              />
              <MinimumNecessary
                value={purpose.minimumNecessaryConfirmed}
                onChange={(minimumNecessaryConfirmed) =>
                  setPurpose({ ...purpose, minimumNecessaryConfirmed })
                }
              />
              <DocumentReviewOptions
                options={options}
                subject={subject}
                onChange={setOptions}
                amendment={!!editingId}
                disabled={review.pending}
              />
              {!recordConsultationId ? (
                <Field label="Motivo da emissão fora de atendimento">
                  <Textarea
                    value={outsideEncounterReason}
                    maxLength={1000}
                    required
                    onChange={(event) => setOutsideEncounterReason(event.target.value)}
                  />
                </Field>
              ) : null}
              {amendmentError || reviewError || review.error ? (
                <p role="alert" className="text-sm text-clinical-danger-ink">
                  {amendmentError ?? reviewError ?? review.error?.message}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    Boolean(amendmentError || reviewError) ||
                    !target ||
                    review.pending ||
                    requestedExams.length === 0 ||
                    !clinicalIndication.trim() ||
                    (!recordConsultationId && outsideEncounterReason.trim().length < 5)
                  }
                  onClick={review.prepare}
                >
                  <FilePlus2 size={16} /> Revisar solicitação
                </Button>
                {editingId ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setEditingId(null);
                      setEditingUpdatedAt(null);
                      setEditingSourceHead(null);
                      setPurpose(emptyExamRequestPurpose);
                      setOptions(initialReviewOptions());
                      setRecordConsultationId(consultationId);
                      setExams("");
                      setClinicalIndication("");
                      setNotes("");
                      setOutsideEncounterReason("");
                    }}
                  >
                    Cancelar edição
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </>
      ) : (
        <p className="text-sm text-clinical-muted">Modo somente leitura.</p>
      )}
      {showHistory && (
        <ExamTrackingPanel
          key={patient.id}
          patientId={patient.id}
          orders={examRequests}
          canWrite={canWrite}
        />
      )}
      {showDocuments ? (
        <PatientDocumentsPanel
          canWrite={canWrite}
          patientId={patient.id}
          consultationId={consultationId}
          patientDocuments={patientDocuments}
          onSaved={onSaved}
        />
      ) : null}
      {showHistory ? (
        <RecordList
          id={!consultationId ? "exam-requests-history" : undefined}
          title="Solicitações anteriores"
          empty="Nenhum exame solicitado."
          items={examRequests.map((examRequest) => ({
            id: examRequest.id,
            title: examRequest.requestedExams.join(", "),
            subtitle: formatDateTime(examRequest.createdAt),
            body: (
              <div className="grid gap-2">
                <p>{examRequest.clinicalIndication}</p>
                <div className="flex flex-wrap gap-2">
                  {canWrite ? (
                    <Button variant="secondary" onClick={() => beginEditing(examRequest)}>
                      <FilePenLine size={16} /> Editar com revisão
                    </Button>
                  ) : null}
                  {examRequest.issue?.mode !== "clinical_record" ? (
                    <DocumentDeliveryToggle
                      documentType="examRequest"
                      documentId={examRequest.id}
                      patientId={examRequest.patientId}
                      sourceHead={examRequest.sourceHead}
                      issue={examRequest.issue}
                      deliveredAt={examRequest.deliveredAt}
                      canWrite={canWrite}
                      onUpdated={onSaved}
                    />
                  ) : null}
                  <a
                    className="no-print self-center text-sm font-medium text-clinical-primary hover:underline"
                    href={`/print/exam-requests/${examRequest.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {examRequest.issue && examRequest.issue.mode !== "clinical_record"
                      ? "Abrir documento e opções de entrega"
                      : "Abrir documento"}
                  </a>
                </div>
              </div>
            ),
          }))}
        />
      ) : null}
      {canWrite && review.prepared ? (
        <EmissionReviewDialog
          title={editingId ? "Revisar alteração da solicitação" : "Revisar e emitir solicitação"}
          patient={patient}
          pending={review.pending}
          blocked={review.blocked}
          error={review.error}
          warnings={review.warnings}
          decisionLocked={review.decisionLocked}
          acknowledged={review.warningAck}
          acknowledgementReason={review.warningReason}
          onAcknowledged={review.setWarningAck}
          onAcknowledgementReason={review.setWarningReason}
          confirmLabel={editingId ? "Confirmar alteração" : "Confirmar emissão"}
          onCancel={review.cancel}
          onConfirm={review.confirm}
        >
          <CanonicalDocumentReview review={review.prepared.review} />
        </EmissionReviewDialog>
      ) : null}
    </Panel>
  );
}
