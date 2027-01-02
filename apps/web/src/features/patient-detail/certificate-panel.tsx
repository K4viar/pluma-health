import { useToast } from "@pluma/ui";
import {
  medicalCertificateSchema,
  type CreateMedicalCertificateInput,
} from "@pluma/contracts/certificate";
import { Schema } from "effect";
import { useQueryClient } from "@tanstack/react-query";
import {
  certificatePurposeDraftSchema,
  certificatePurposeIncomplete,
  emptyCertificatePurpose,
  renewCertificatePurpose,
  type CertificatePurpose,
  type CertificateDocumentContent,
} from "@pluma/contracts/clinical/document-purpose";
import { initialReviewOptions, reviewOptionsError } from "@pluma/client-runtime/document-review-ui";
import type { DocumentTarget } from "@pluma/contracts/clinical/document-review";
import { CanonicalDocumentReview, DocumentReviewOptions } from "./document-review-ui";
import {
  CertificatePurposeFields,
  certificatePurposeLabels,
  chooseCertificatePurpose,
} from "./document-purpose-fields";
import { usePurposeReview } from "./use-purpose-review";
import { FilePenLine, FilePlus2 } from "lucide-react";
import { useRef, useState } from "react";
import {
  Button,
  Field,
  Panel,
  Select,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import type { listCertificates } from "../../lib/api";
import { queryKeys } from "../../lib/api";
import { amendmentTargetError, requireAmendmentTarget } from "./amendment-target";
import { EmissionReviewDialog } from "./emission-review-dialog";
import { certificateLabel, createEmptyCertificateForm, formatDateTime } from "./helpers";
import { DocumentDeliveryToggle, RecordList } from "./record-list";
import { focusClinicalSection, SectionJump } from "./section-anchor";
import type { Patient } from "./types";
import { clinicalFormDraftLabel, useClinicalFormDraft } from "./use-clinical-form-draft";

type Certificates = Awaited<ReturnType<typeof listCertificates>>["medicalCertificates"];
const isCertificateType = Schema.is(medicalCertificateSchema.fields.certificateType);
const isCertificatePurpose = Schema.is(certificatePurposeDraftSchema);
const isCertificateRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

type CertificateForm = CreateMedicalCertificateInput & { purpose: CertificatePurpose };
function emptyForm(patientId: string, consultationId: string | null): CertificateForm {
  return {
    ...createEmptyCertificateForm(patientId, consultationId),
    purpose: emptyCertificatePurpose("attendance"),
  };
}

export function CertificatePanel({
  canWrite,
  patient,
  consultationId = null,
  certificates,
  onSaved,
  showHistory = true,
}: {
  canWrite: boolean;
  patient: Patient;
  consultationId?: string | null;
  certificates: Certificates;
  onSaved: () => Promise<void>;
  showHistory?: boolean;
}) {
  const { toast } = useToast();
  const client = useQueryClient();
  const editorHeading = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<CertificateForm>(() => emptyForm(patient.id, consultationId));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingUpdatedAt, setEditingUpdatedAt] = useState<string | null>(null);
  const [editingSourceHead, setEditingSourceHead] = useState<string | null>(null);
  const [options, setOptions] = useState(initialReviewOptions);
  const amendmentError = amendmentTargetError(
    certificates,
    patient.id,
    editingId,
    editingUpdatedAt,
  );
  const formDraft = useClinicalFormDraft({
    consultationId: canWrite ? consultationId : null,
    formType: "medicalCertificate",
    value: { form, editingId, editingUpdatedAt, editingSourceHead },
    onRestore: (payload) => {
      const target = certificates.find(
        (item) =>
          item.patientId === patient.id &&
          item.id === payload.editingId &&
          item.updatedAt === payload.editingUpdatedAt,
      );
      const restored = restoreCertificateForm(payload.form, patient.id, consultationId);
      if (!restored) throw new Error("Não foi possível reconhecer o rascunho de atestado.");
      if (restored) {
        setForm(
          target
            ? {
                ...restored,
                consultationId: target.consultationId,
                outsideEncounterReason: target.outsideEncounterReason,
              }
            : restored,
        );
      }
      setEditingUpdatedAt(
        typeof payload.editingUpdatedAt === "string" ? payload.editingUpdatedAt : null,
      );
      setEditingId(typeof payload.editingId === "string" ? payload.editingId : null);
      setEditingSourceHead(
        typeof payload.editingSourceHead === "string" ? payload.editingSourceHead : null,
      );
      setOptions(initialReviewOptions());
    },
  });
  const editorScope = { patientId: patient.id, consultationId };
  const verifyAmendment = (id: string, updatedAt: string | null) => {
    formDraft.assertCurrent(editorScope);
    const latest = client.getQueryState<Awaited<ReturnType<typeof listCertificates>>>(
      queryKeys.certificates(patient.id),
    );
    return requireAmendmentTarget(
      latest?.status === "success" && !latest.isInvalidated
        ? latest.data?.medicalCertificates
        : undefined,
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
  const content: CertificateDocumentContent = {
    kind: "medicalCertificate",
    purpose: form.purpose,
    certificateType: form.certificateType,
    body: form.purpose.kind === "internal_legacy" ? form.body : "",
    startDate: null,
    durationDays: null,
    outsideEncounterReason: form.outsideEncounterReason,
  };
  const review = usePurposeReview({
    draft: formDraft,
    editor: editorScope,
    target,
    content,
    options,
    subject,
    needsCompanion: form.purpose.kind === "accompaniment",
    verifyTarget: () => {
      if (editingId) {
        verifyAmendment(editingId, editingUpdatedAt);
        const latest = client
          .getQueryData<Awaited<ReturnType<typeof listCertificates>>>(
            queryKeys.certificates(patient.id),
          )
          ?.medicalCertificates.find((item) => item.id === editingId);
        if (!editingSourceHead || latest?.sourceHead !== editingSourceHead)
          throw new Error("A revisão do atestado mudou, reabra o registro para revisar.");
      } else formDraft.assertCurrent(form);
    },
    onConfirmed: async (token, revision) => {
      const nextForm = emptyForm(patient.id, consultationId);
      if (
        formDraft.consumeReviewed(
          { form: nextForm, editingId: null, editingUpdatedAt: null, editingSourceHead: null },
          token,
          revision,
        )
      ) {
        setForm(nextForm);
        setEditingId(null);
        setEditingUpdatedAt(null);
        setEditingSourceHead(null);
        setOptions(initialReviewOptions());
        toast({
          title: editingId ? "Atestado atualizado." : "Atestado registrado.",
          tone: "success",
        });
      }
      await onSaved();
    },
  });
  const reviewError = reviewOptionsError(options, subject, form.purpose.kind === "accompaniment");
  const currentPeriodRequired =
    form.purpose.kind === "medical_leave" &&
    (!form.purpose.startDate || !form.purpose.durationDays);

  const beginEditing = (certificate: Certificates[number]) => {
    setEditingId(certificate.id);
    setEditingUpdatedAt(certificate.updatedAt);
    setEditingSourceHead(certificate.sourceHead ?? null);
    setOptions(initialReviewOptions());
    setForm({
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      consultationId: certificate.consultationId,
      outsideEncounterReason: certificate.outsideEncounterReason,
      certificateType: certificate.certificateType,
      purpose: certificate.purpose
        ? renewCertificatePurpose(certificate.purpose)
        : { kind: "internal_legacy" },
      body: certificate.body,
      startDate: certificate.startDate,
      durationDays: certificate.durationDays,
    });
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
          {formDraft.error ?? "Recuperando rascunho criptografado do atestado..."}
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
    <Panel className={consultationId ? "" : "max-w-3xl"}>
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
          title="Atestados"
          action={
            showHistory && !consultationId ? (
              <SectionJump id="certificates-history">
                Ver atestados anteriores{certificates.length ? ` (${certificates.length})` : ""}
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
                Editando um atestado emitido. A alteração criará uma revisão auditável.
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
          <div className="grid min-w-0 gap-3">
            <div className="grid gap-3">
              <Field label="Tipo">
                <Select
                  value={form.purpose.kind}
                  disabled={Boolean(editingId) || review.pending}
                  onChange={(event) => {
                    const purpose = chooseCertificatePurpose(event.target.value);
                    if (purpose.kind === "internal_legacy") return;
                    setForm({
                      ...form,
                      purpose,
                      certificateType: purpose.kind,
                      body: "",
                      startDate: null,
                      durationDays: null,
                    });
                    setOptions(initialReviewOptions());
                  }}
                >
                  {certificatePurposeLabels.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                  {form.purpose.kind === "internal_legacy" && (
                    <option value="internal_legacy">Atestado legado (interno)</option>
                  )}
                </Select>
              </Field>
              <CertificatePurposeFields
                purpose={form.purpose}
                onChange={(purpose) => setForm({ ...form, purpose })}
              />
              {form.purpose.kind === "internal_legacy" && (
                <Field label="Texto do registro interno">
                  <Textarea
                    value={form.body}
                    onChange={(event) => setForm({ ...form, body: event.target.value })}
                  />
                </Field>
              )}
              <DocumentReviewOptions
                options={options}
                subject={subject}
                onChange={setOptions}
                needsCompanion={form.purpose.kind === "accompaniment"}
                amendment={!!editingId}
                disabled={review.pending}
              />
              {currentPeriodRequired && (
                <p className="text-sm text-clinical-warning-ink">
                  Afastamento exige data inicial e período.
                </p>
              )}
              {!form.consultationId ? (
                <Field label="Motivo da emissão fora de atendimento">
                  <Textarea
                    value={form.outsideEncounterReason ?? ""}
                    required
                    onChange={(event) =>
                      setForm({ ...form, outsideEncounterReason: event.target.value || null })
                    }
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
                    (form.purpose.kind === "internal_legacy" && !form.body.trim()) ||
                    certificatePurposeIncomplete(form.purpose) ||
                    (!form.consultationId && (form.outsideEncounterReason?.trim().length ?? 0) < 5)
                  }
                  onClick={review.prepare}
                >
                  <FilePlus2 size={16} /> Revisar atestado
                </Button>
                {editingId ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setEditingId(null);
                      setEditingUpdatedAt(null);
                      setEditingSourceHead(null);
                      setOptions(initialReviewOptions());
                      setForm(emptyForm(patient.id, consultationId));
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
      {showHistory ? (
        <RecordList
          id={!consultationId ? "certificates-history" : undefined}
          title="Atestados anteriores"
          empty="Nenhum atestado emitido."
          items={certificates.map((certificate) => ({
            id: certificate.id,
            title: certificateLabel(certificate.certificateType),
            subtitle: formatDateTime(certificate.createdAt),
            body: (
              <div className="grid gap-2">
                <p>{certificate.body}</p>
                <div className="flex flex-wrap gap-2">
                  {canWrite ? (
                    <Button variant="secondary" onClick={() => beginEditing(certificate)}>
                      <FilePenLine size={16} /> Editar com revisão
                    </Button>
                  ) : null}
                  {certificate.issue?.mode !== "clinical_record" ? (
                    <DocumentDeliveryToggle
                      documentType="medicalCertificate"
                      documentId={certificate.id}
                      patientId={certificate.patientId}
                      sourceHead={certificate.sourceHead}
                      issue={certificate.issue}
                      deliveredAt={certificate.deliveredAt}
                      canWrite={canWrite}
                      onUpdated={onSaved}
                    />
                  ) : null}
                  <a
                    className="no-print self-center text-sm font-medium text-clinical-primary hover:underline"
                    href={`/print/certificates/${certificate.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {certificate.issue && certificate.issue.mode !== "clinical_record"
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
          title={editingId ? "Revisar alteração do atestado" : "Revisar e emitir atestado"}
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

function restoreCertificateForm(
  value: unknown,
  patientId: string,
  consultationId: string | null,
): CertificateForm | null {
  if (!isCertificateRecord(value)) {
    return null;
  }
  const record = value;
  if (record.purpose !== undefined && !isCertificatePurpose(record.purpose))
    throw new Error("Este rascunho contém uma finalidade não reconhecida.");
  if (!isCertificateType(record.certificateType) || typeof record.body !== "string") {
    return null;
  }
  const recordConsultationId =
    typeof record.consultationId === "string" || record.consultationId === null
      ? record.consultationId
      : consultationId;
  return {
    requestId: typeof record.requestId === "string" ? record.requestId : crypto.randomUUID(),
    patientId,
    consultationId: recordConsultationId,
    outsideEncounterReason:
      !recordConsultationId && typeof record.outsideEncounterReason === "string"
        ? record.outsideEncounterReason
        : null,
    certificateType: record.certificateType,
    purpose: isCertificatePurpose(record.purpose) ? record.purpose : { kind: "internal_legacy" },
    body: record.body,
    startDate: typeof record.startDate === "string" ? record.startDate : null,
    durationDays: typeof record.durationDays === "number" ? record.durationDays : null,
  };
}
