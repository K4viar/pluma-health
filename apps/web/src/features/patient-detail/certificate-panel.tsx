import { useToast } from "@pluma/ui";
import {
  medicalCertificateSchema,
  type CreateMedicalCertificateInput,
} from "@pluma/contracts/certificate";
import { Schema } from "effect";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FilePenLine, FilePlus2 } from "lucide-react";
import { useRef, useState } from "react";
import {
  Button,
  Field,
  Input,
  Panel,
  Select,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import type { listCertificates } from "../../lib/api";
import { createCertificate, updateCertificate, queryKeys } from "../../lib/api";
import { amendmentTargetError, requireAmendmentTarget } from "./amendment-target";
import { EmissionReviewDialog } from "./emission-review-dialog";
import {
  certificateLabel,
  createEmptyCertificateForm,
  formatDate,
  formatDateTime,
} from "./helpers";
import { RecordList } from "./record-list";
import { focusClinicalSection, SectionJump } from "./section-anchor";
import type { Patient } from "./types";
import { clinicalFormDraftLabel, useClinicalFormDraft } from "./use-clinical-form-draft";

type Certificates = Awaited<ReturnType<typeof listCertificates>>["medicalCertificates"];
const readCertificateType = Schema.decodeUnknownSync(
  medicalCertificateSchema.fields.certificateType,
);
const isCertificateType = Schema.is(medicalCertificateSchema.fields.certificateType);
const isCertificateRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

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
  const [form, setForm] = useState<CreateMedicalCertificateInput>(() =>
    createEmptyCertificateForm(patient.id, consultationId),
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingUpdatedAt, setEditingUpdatedAt] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const amendmentError = amendmentTargetError(
    certificates,
    patient.id,
    editingId,
    editingUpdatedAt,
  );
  const formDraft = useClinicalFormDraft({
    consultationId: canWrite ? consultationId : null,
    formType: "medicalCertificate",
    value: { form, editingId, editingUpdatedAt },
    onRestore: (payload) => {
      const target = certificates.find(
        (item) =>
          item.patientId === patient.id &&
          item.id === payload.editingId &&
          item.updatedAt === payload.editingUpdatedAt,
      );
      const restored = restoreCertificateForm(payload.form, patient.id, consultationId);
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
  const openReview = () => {
    try {
      if (editingId) verifyAmendment(editingId, editingUpdatedAt);
      else formDraft.assertCurrent(form);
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
        return createCertificate({
          ...form,
          expectedDraftRevision: await formDraft.revisionForSave(form),
        });
      verifyAmendment(targetId, targetUpdatedAt);
      await formDraft.revisionForSave(editorScope);
      const expectedUpdatedAt = verifyAmendment(targetId, targetUpdatedAt);
      return updateCertificate(targetId, {
        expectedUpdatedAt,
        certificateType: form.certificateType,
        body: form.body,
        startDate: form.startDate ?? null,
        durationDays: form.durationDays ?? null,
      });
    },
    onSuccess: async (_record, edited) => {
      toast({
        title: edited.editingId ? "Atestado atualizado." : "Atestado emitido.",
        tone: "success",
      });
      const nextForm = createEmptyCertificateForm(patient.id, consultationId);
      setForm(nextForm);
      setEditingId(null);
      setEditingUpdatedAt(null);
      setReviewOpen(false);
      await formDraft.clear({ form: nextForm, editingId: null, editingUpdatedAt: null });
      await onSaved();
    },
  });
  const missingLeavePeriod =
    form.certificateType === "medical_leave" && (!form.startDate || !form.durationDays);

  const beginEditing = (certificate: Certificates[number]) => {
    setEditingId(certificate.id);
    setEditingUpdatedAt(certificate.updatedAt);
    setForm({
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      consultationId: certificate.consultationId,
      outsideEncounterReason: certificate.outsideEncounterReason,
      certificateType: certificate.certificateType,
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
          title="Atestados"
          description="Revise identidade e conteúdo antes de emitir."
          action={
            showHistory && !consultationId ? (
              <SectionJump id="certificates-history">
                Ver atestados anteriores ({certificates.length})
              </SectionJump>
            ) : undefined
          }
        />
      </div>
      {canWrite ? (
        <>
          {editingId ? (
            <div className="mb-3 rounded-md border border-clinical-info/35 bg-clinical-info-surface p-3 text-sm text-clinical-info-ink">
              Editando um atestado emitido. A alteração criará uma revisão auditável.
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
          <div
            className={
              consultationId ? "grid min-w-0 gap-3" : "grid min-w-0 gap-3 xl:grid-cols-[1fr_0.9fr]"
            }
          >
            <div className="grid gap-3">
              <Field label="Tipo">
                <Select
                  value={form.certificateType}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      certificateType: readCertificateType(event.target.value),
                    })
                  }
                >
                  <option value="attendance">Comparecimento</option>
                  <option value="medical_leave">Afastamento</option>
                  <option value="fitness">Aptidão</option>
                  <option value="other">Outro</option>
                </Select>
              </Field>
              <Field label="Texto">
                <Textarea
                  value={form.body}
                  required
                  onChange={(event) => setForm({ ...form, body: event.target.value })}
                />
              </Field>
              <div className="grid min-w-0 gap-3 grid-cols-2">
                <Field label="Data inicial">
                  <Input
                    value={form.startDate ?? ""}
                    type="date"
                    required={form.certificateType === "medical_leave"}
                    onChange={(event) =>
                      setForm({ ...form, startDate: event.target.value || null })
                    }
                  />
                </Field>
                <Field label="Dias">
                  <Input
                    value={form.durationDays ?? ""}
                    type="number"
                    min={1}
                    required={form.certificateType === "medical_leave"}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        durationDays: event.target.value ? Number(event.target.value) : null,
                      })
                    }
                  />
                </Field>
              </div>
              {missingLeavePeriod ? (
                <p className="text-sm text-clinical-warning-ink">
                  Afastamento exige data inicial e período.
                </p>
              ) : null}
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
              {amendmentError || reviewError ? (
                <p role="alert" className="text-sm text-clinical-danger-ink">
                  {amendmentError ?? reviewError}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    Boolean(amendmentError) ||
                    !form.body.trim() ||
                    missingLeavePeriod ||
                    (!form.consultationId && (form.outsideEncounterReason?.trim().length ?? 0) < 5)
                  }
                  onClick={openReview}
                >
                  <FilePlus2 size={16} /> Revisar atestado
                </Button>
                {editingId ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setEditingId(null);
                      setEditingUpdatedAt(null);
                      setForm(createEmptyCertificateForm(patient.id, consultationId));
                    }}
                  >
                    Cancelar edição
                  </Button>
                ) : null}
              </div>
            </div>
            <div className="rounded-md border border-clinical-border bg-clinical-surface-subtle p-4 text-sm text-clinical-text">
              <h3 className="mb-3 font-semibold">Prévia do conteúdo</h3>
              <p>
                <strong>Tipo:</strong> {certificateLabel(form.certificateType)}
              </p>
              <p className="mt-2 whitespace-pre-wrap">{form.body || "Texto do atestado..."}</p>
              {form.startDate ? <p className="mt-3">Início: {formatDate(form.startDate)}</p> : null}
              {form.durationDays ? <p>Período: {form.durationDays} dia(s)</p> : null}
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
                  <a
                    className="no-print self-center text-sm font-medium text-clinical-primary hover:underline"
                    href={`/print/certificates/${certificate.id}`}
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
          title={editingId ? "Revisar alteração do atestado" : "Revisar e emitir atestado"}
          patient={patient}
          pending={mutation.isPending}
          blocked={!!amendmentError}
          error={amendmentError ? new Error(amendmentError) : mutation.error}
          confirmLabel={editingId ? "Confirmar alteração" : "Confirmar emissão"}
          onCancel={() => setReviewOpen(false)}
          onConfirm={() => mutation.mutate({ editingId, editingUpdatedAt })}
        >
          <p>
            <strong>Tipo:</strong> {certificateLabel(form.certificateType)}
          </p>
          <p className="whitespace-pre-wrap">{form.body}</p>
          {form.startDate ? (
            <p>
              <strong>Data inicial:</strong> {formatDate(form.startDate)}
            </p>
          ) : null}
          {form.durationDays ? (
            <p>
              <strong>Período:</strong> {form.durationDays} dia(s)
            </p>
          ) : null}
          <p>
            <strong>Atendimento:</strong>{" "}
            {form.consultationId ? "vinculado ao atendimento" : "fora de atendimento"}
          </p>
          {form.outsideEncounterReason ? (
            <p>
              <strong>Motivo fora de atendimento:</strong> {form.outsideEncounterReason}
            </p>
          ) : null}
        </EmissionReviewDialog>
      ) : null}
    </Panel>
  );
}

function restoreCertificateForm(
  value: unknown,
  patientId: string,
  consultationId: string | null,
): CreateMedicalCertificateInput | null {
  if (!isCertificateRecord(value)) {
    return null;
  }
  const record = value;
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
    body: record.body,
    startDate: typeof record.startDate === "string" ? record.startDate : null,
    durationDays: typeof record.durationDays === "number" ? record.durationDays : null,
  };
}
