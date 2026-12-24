import { useToast } from "@pluma/ui";
import type { CreateExamRequestInput } from "@pluma/contracts/exam-request";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { createExamRequest, updateExamRequest, queryKeys } from "../../lib/api";
import { amendmentTargetError, requireAmendmentTarget } from "./amendment-target";
import { EmissionReviewDialog } from "./emission-review-dialog";
import { formatDateTime } from "./helpers";
import { PatientDocumentsPanel } from "./patient-documents-panel";
import { RecordList } from "./record-list";
import { focusClinicalSection, SectionJump } from "./section-anchor";
import type { Patient } from "./types";
import { clinicalFormDraftLabel, useClinicalFormDraft } from "./use-clinical-form-draft";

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
  const editorHeading = useRef<HTMLDivElement>(null);
  const examsInput = useRef<HTMLInputElement>(null);
  const [requestId, setRequestId] = useState<string>(() => crypto.randomUUID());
  const [recordConsultationId, setRecordConsultationId] = useState<string | null>(consultationId);
  const [exams, setExams] = useState("");
  const [clinicalIndication, setClinicalIndication] = useState("");
  const [notes, setNotes] = useState("");
  const [outsideEncounterReason, setOutsideEncounterReason] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);
  const [editingUpdatedAt, setEditingUpdatedAt] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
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
      setCopiedFrom(typeof payload.copiedFrom === "string" ? payload.copiedFrom : null);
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
  const openReview = () => {
    try {
      if (editingId) verifyAmendment(editingId, editingUpdatedAt);
      else formDraft.assertCurrent(input);
      setReviewError(null);
      setReviewOpen(true);
    } catch (cause) {
      setReviewError(cause instanceof Error ? cause.message : "Revise o contexto do documento.");
    }
  };
  const mutation = useMutation({
    mutationFn: async ({
      editingId: targetId,
      editingUpdatedAt: targetUpdatedAt,
    }: {
      editingId: string | null;
      editingUpdatedAt: string | null;
    }) => {
      if (!targetId)
        return createExamRequest({
          ...input,
          expectedDraftRevision: await formDraft.revisionForSave(input),
        });
      verifyAmendment(targetId, targetUpdatedAt);
      await formDraft.revisionForSave(editorScope);
      const expectedUpdatedAt = verifyAmendment(targetId, targetUpdatedAt);
      return updateExamRequest(targetId, {
        expectedUpdatedAt,
        requestedExams,
        clinicalIndication,
        notes,
      });
    },
    onSuccess: async (_record, edited) => {
      toast({
        title: edited.editingId
          ? "Solicitação de exames atualizada."
          : "Solicitação de exames emitida.",
        tone: "success",
      });
      const nextRequestId = crypto.randomUUID();
      setRequestId(nextRequestId);
      setRecordConsultationId(consultationId);
      setExams("");
      setClinicalIndication("");
      setNotes("");
      setOutsideEncounterReason("");
      setEditingId(null);
      setEditingUpdatedAt(null);
      setCopiedFrom(null);
      setReviewOpen(false);
      await formDraft.clear({
        requestId: nextRequestId,
        recordConsultationId: consultationId,
        exams: "",
        clinicalIndication: "",
        notes: "",
        outsideEncounterReason: "",
        editingId: null,
        editingUpdatedAt: null,
        copiedFrom: null,
      });
      await onSaved();
    },
  });

  const addExamGroup = (values: string[]) => {
    setExams([...new Set([...requestedExams, ...values])].join(", "));
    examsInput.current?.focus();
  };

  const beginEditing = (examRequest: ExamRequests[number]) => {
    setEditingId(examRequest.id);
    setEditingUpdatedAt(examRequest.updatedAt);
    setRecordConsultationId(examRequest.consultationId);
    setCopiedFrom(null);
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
          description="Selecione os exames, registre a indicação e revise antes de emitir."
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
          {editingId ? (
            <div className="mb-3 rounded-md border border-clinical-info/35 bg-clinical-info-surface p-3 text-sm text-clinical-info-ink">
              Editando uma solicitação emitida. A alteração criará uma revisão auditável.
            </div>
          ) : null}
          {copiedFrom ? (
            <div className="mb-3 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink">
              Dados copiados da solicitação de {copiedFrom}. Revise indicação e exames.
            </div>
          ) : null}
          {consultationId ? (
            <output className="block mb-3 text-xs text-clinical-muted">
              {clinicalFormDraftLabel(formDraft.status)}
            </output>
          ) : null}
          {formDraft.error ? (
            <div
              className="mb-3 rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink"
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
          <div className="grid gap-3">
            <div className="grid gap-3">
              <div className="flex flex-wrap gap-2">
                {Object.entries(groups).map(([label, values]) => (
                  <Button key={label} variant="secondary" onClick={() => addExamGroup(values)}>
                    {label}
                  </Button>
                ))}
                {examRequests[0] ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const previous = examRequests[0];
                      if (previous) {
                        setEditingId(null);
                        setEditingUpdatedAt(null);
                        setRecordConsultationId(consultationId);
                        setCopiedFrom(formatDateTime(previous.createdAt));
                        setRequestId(crypto.randomUUID());
                        setExams(previous.requestedExams.join(", "));
                        setClinicalIndication(previous.clinicalIndication);
                        setNotes(previous.notes);
                        setOutsideEncounterReason("");
                      }
                    }}
                  >
                    Duplicar último
                  </Button>
                ) : null}
              </div>
              <Field label="Exames solicitados">
                <Input
                  ref={examsInput}
                  value={exams}
                  placeholder="Hemograma, ECG"
                  required
                  onChange={(event) => setExams(event.target.value)}
                />
              </Field>
              <Field label="Indicação clínica">
                <Textarea
                  value={clinicalIndication}
                  required
                  onChange={(event) => setClinicalIndication(event.target.value)}
                />
              </Field>
              <Field label="Notas">
                <Textarea
                  className="min-h-12!"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
              </Field>
              {!recordConsultationId ? (
                <Field label="Motivo da emissão fora de atendimento">
                  <Textarea
                    value={outsideEncounterReason}
                    required
                    onChange={(event) => setOutsideEncounterReason(event.target.value)}
                  />
                </Field>
              ) : null}
              {amendmentError || reviewError ? (
                <p role="alert" className="text-sm text-clinical-danger-ink">
                  {amendmentError ?? reviewError}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    Boolean(amendmentError) ||
                    requestedExams.length === 0 ||
                    !clinicalIndication.trim() ||
                    (!recordConsultationId && outsideEncounterReason.trim().length < 5)
                  }
                  onClick={openReview}
                >
                  <FilePlus2 size={16} /> Revisar solicitação
                </Button>
                {editingId ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setEditingId(null);
                      setEditingUpdatedAt(null);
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
                  <a
                    className="no-print self-center text-sm font-medium text-clinical-primary hover:underline"
                    href={`/print/exam-requests/${examRequest.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Abrir documento e opções de entrega
                  </a>
                </div>
              </div>
            ),
          }))}
        />
      ) : null}
      {canWrite && reviewOpen ? (
        <EmissionReviewDialog
          title={editingId ? "Revisar alteração da solicitação" : "Revisar e emitir solicitação"}
          patient={patient}
          pending={mutation.isPending}
          blocked={!!amendmentError}
          error={amendmentError ? new Error(amendmentError) : mutation.error}
          confirmLabel={editingId ? "Confirmar alteração" : "Confirmar emissão"}
          onCancel={() => setReviewOpen(false)}
          onConfirm={() => mutation.mutate({ editingId, editingUpdatedAt })}
        >
          <p>
            <strong>Exames:</strong> {requestedExams.join(", ")}
          </p>
          <p>
            <strong>Indicação clínica:</strong> {clinicalIndication}
          </p>
          {notes ? (
            <p>
              <strong>Notas:</strong> {notes}
            </p>
          ) : null}
          <p>
            <strong>Atendimento:</strong>{" "}
            {recordConsultationId ? "vinculado ao atendimento" : "fora de atendimento"}
          </p>
          {outsideEncounterReason ? (
            <p>
              <strong>Motivo fora de atendimento:</strong> {outsideEncounterReason}
            </p>
          ) : null}
        </EmissionReviewDialog>
      ) : null}
    </Panel>
  );
}
