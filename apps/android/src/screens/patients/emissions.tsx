import { ExamTrackingPanel } from "./exam-tracking-panel";
import { formatDateTime } from "@pluma/shared/patient-display";
import type {
  ConfirmDocumentReview,
  DocumentReuseSource,
} from "@pluma/contracts/clinical/document-review";
import { usePrivateForm } from "./private-form";
import { prescriptionDraftFields, examDraftFields, certificateDraftFields } from "./draft-fields";
import type { CatalogSelection } from "@pluma/contracts/rx/prescription-safety";
import { prescriptionDispensationNotice } from "@pluma/contracts/prescription";
import type { MedicalCertificate } from "@pluma/contracts/certificate";
import { documentTemplateSchema } from "@pluma/contracts/clinical/library";
import type { ExamRequest } from "@pluma/contracts/exam-request";
import {
  emptyCertificatePurpose,
  certificatePurposeIncomplete,
  emptyExamRequestPurpose,
  renewCertificatePurpose,
  type CertificatePurpose,
  type CertificateDocumentContent,
  type ExamRequestDocumentContent,
} from "@pluma/contracts/clinical/document-purpose";
import {
  CertificatePurposeFields,
  DiagnosisDisclosureFields,
  MinimumNecessary,
} from "./purpose-fields";
import { usePurposeReview } from "./purpose-review";
import {
  createPrescriptionInputSchema,
  type CreatePrescriptionInput,
  type Prescription,
} from "@pluma/contracts/prescription";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { Schema } from "effect";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type {
  DocumentReviewResult,
  DocumentTarget,
} from "@pluma/contracts/clinical/document-review";
import {
  initialReviewOptions,
  assertPreparedRxReview,
  assertConfirmedRxReview,
  exactRxConfirmCommand,
  reviewLayoutRequest,
  reviewIdentityCheck,
  reviewOptionsError,
} from "@pluma/client-runtime/document-review-ui";
import { DocumentReviewOptions, EmissionReviewStep } from "./document-review-ui";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { Skeleton } from "../../skeleton";
import { stableJsonStringify } from "@pluma/shared/json";
import {
  type DraftMedication,
  type MedicationSelection,
  type ReferenceTicket,
  emptyMedication,
  withMedicationId,
  restoreMedicationRows,
  prescriptionMedications,
  editMedicationRows,
  invalidateMedicationSelection,
  selectMedication,
  referenceTicket,
  sameReferenceTicket,
  applyMedicationReference,
  canApplyObservedMedicationEdit,
  legacyMedicationDraftLineage,
} from "@pluma/client-runtime/rx-editor";
import { Action, Field, Message, Section } from "../../ui";
import { Choices } from "../controls";
import { RxLibrary } from "./rx-library";
import type { PatientPanelProps } from "./types";

const medicationFields = [
  ["medicationName", "Medicamento"],
  ["dosage", "Dose"],
  ["route", "Via"],
  ["frequency", "Frequência"],
  ["duration", "Duração"],
  ["quantity", "Quantidade"],
  ["instructions", "Instruções"],
] as const;
type PrescriptionDraft = Omit<CreatePrescriptionInput, "medications"> & {
  medications: DraftMedication[];
};

function prescriptionInput(draft: PrescriptionDraft): CreatePrescriptionInput {
  return { ...draft, medications: prescriptionMedications(draft.medications) };
}
const certificateTypes = [
  ["attendance", "Comparecimento"],
  ["medical_leave", "Afastamento"],
  ["accompaniment", "Acompanhamento"],
  ["health_statement", "Atestado de saúde"],
] as const;

export function PrescriptionsPanel(props: PatientPanelProps) {
  const { hub, patient, encounter, canWrite, open } = props;
  const queries = useQueryClient();
  const key = ["chart", patient.id, "prescriptions"];
  const records = useQuery({
    queryKey: key,
    queryFn: () => hub.prescriptions.listPrescriptions(patient.id),
  });
  const safety = useQuery({
    queryKey: ["chart", patient.id, "safety"],
    enabled: canWrite,
    queryFn: () => hub.records.listPatientSafetyEntries(patient.id),
  });
  const draft = usePrivateForm(props, "prescription", prescriptionDraftFields);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const data = draft.value;
  const rows = data ? restoreMedicationRows(data.form.medications, data.form.requestId) : null;
  const form: PrescriptionDraft | null =
    data && rows
      ? {
          ...data.form,
          medications: rows,
          warningOverride: null,
        }
      : null;
  const [selection, setSelection] = useState<MedicationSelection>({ rowId: null, generation: 0 });
  const selectionRef = useRef(selection);
  const focusMedication = (id: string | null) => {
    const next = selectMedication(selectionRef.current, id);
    selectionRef.current = next;
    setSelection(next);
  };
  const resetSelection = () => {
    const next = invalidateMedicationSelection({ ...selectionRef.current, rowId: null });
    selectionRef.current = next;
    setSelection(next);
  };
  const invalidateSearch = () => {
    const next = invalidateMedicationSelection(selectionRef.current);
    selectionRef.current = next;
    setSelection(next);
  };
  const editing = data?.editingId
    ? records.data?.prescriptions.find((r) => r.id === data.editingId)
    : undefined;
  const stale =
    !!data &&
    (data.form.patientId !== patient.id ||
      (data.editingId
        ? !editing || editing.updatedAt !== data.editingUpdatedAt
        : data.form.consultationId !== (encounter?.id ?? null)));
  const [rowEditNotice, setRowEditNotice] = useState<string | null>(null);
  const change = (transform: (current: PrescriptionDraft) => PrescriptionDraft) => {
    try {
      draft.updateCurrent((current) => {
        if (!current || !data || !canApplyObservedMedicationEdit(data, current)) {
          setRowEditNotice("O rascunho mudou. Confira as linhas atuais e repita a edição.");
          return current;
        }
        const medications = restoreMedicationRows(current.form.medications, current.form.requestId);
        if (!medications)
          throw new Error("Formato de medicamentos não reconhecido; rascunho preservado.");
        const next = transform({ ...current.form, medications, warningOverride: null });
        setRowEditNotice(null);
        return {
          ...current,
          form: {
            ...current.form,
            medications: next.medications,
            notes: next.notes,
            outsideEncounterReason: next.outsideEncounterReason ?? null,
          },
        };
      });
    } catch (cause) {
      setRowEditNotice(formatUserError(cause, "Confira as linhas atuais e repita a edição."));
    }
  };
  const setForm = (
    next: PrescriptionDraft,
    target?: Prescription,
    reuseSource?: DocumentReuseSource,
  ) =>
    draft.edit({
      ...(reuseSource && { reuseSource }),
      editingId: target?.id ?? null,
      editingUpdatedAt: target?.updatedAt ?? null,
      form: {
        requestId: next.requestId ?? hub.newRequestId(),
        patientId: patient.id,
        consultationId: next.consultationId ?? null,
        outsideEncounterReason: next.outsideEncounterReason ?? null,
        medications: next.medications,
        notes: next.notes,
      },
    });
  const [review, setReview] = useState<{
    result: DocumentReviewResult;
    source: string;
    intent: string;
    requestId: string;
    warnings: string[];
    amendmentReason: string;
  }>();
  const [options, setOptions] = useState(initialReviewOptions);
  const confirmation = useRef<ConfirmDocumentReview | null>(null);
  const [reason, setReason] = useState("");
  const [ack, setAck] = useState(false);
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const optionsError = reviewOptionsError(options, subject);
  const intent = stableJsonStringify([draft.token, options, subject.sourceHead]);
  const liveIntent = useRef(intent);
  useLayoutEffect(() => {
    liveIntent.current = intent;
  }, [intent, liveIntent]);
  const assertIntent = (reviewed: string) => {
    if (liveIntent.current !== reviewed)
      throw new Error("O formulário ou a modalidade mudou. Revise novamente.");
  };
  const currentReview = review?.intent === intent ? review : undefined;
  const targetForReview = (): DocumentTarget => {
    draft.assertCurrent();
    const target = draft.current();
    if (!target) throw new Error("O rascunho não está disponível.");
    if (!target.editingId) return { operation: "create" };
    const observed =
      queries.getQueryState<Awaited<ReturnType<typeof hub.prescriptions.listPrescriptions>>>(key);
    const doc =
      observed?.status === "success" && !observed.isInvalidated
        ? observed.data?.prescriptions.find(
            (r) => r.id === target.editingId && r.patientId === patient.id,
          )
        : undefined;
    if (!doc?.sourceHead || doc.updatedAt !== target.editingUpdatedAt)
      throw new Error("A revisão do documento mudou. Recarregue o histórico.");
    return {
      operation: "amend",
      id: doc.id,
      expectedUpdatedAt: doc.updatedAt,
      expectedSourceHead: doc.sourceHead,
    };
  };
  const start = (previous?: Prescription, duplicate = false) => {
    if (duplicate && (!previous?.sourceHead || previous.patientId !== patient.id)) return;
    setReview(undefined);
    setReason("");
    resetSelection();
    setOptions(initialReviewOptions());
    setForm(
      {
        requestId: hub.newRequestId(),
        patientId: patient.id,
        consultationId: !duplicate && previous ? previous.consultationId : (encounter?.id ?? null),
        outsideEncounterReason: !duplicate && previous ? previous.outsideEncounterReason : null,
        medications: (previous?.medications ?? [emptyMedication]).map((medication) =>
          withMedicationId(medication, hub.newRequestId()),
        ),
        notes: !duplicate ? (previous?.notes ?? "") : "",
        warningOverride: null,
      },
      duplicate ? undefined : previous,
      duplicate && previous?.sourceHead
        ? { kind: "prescription", sourceId: previous.id, sourceHead: previous.sourceHead }
        : undefined,
    );
  };
  const success = useSuccessNotice();
  const preview = useMutation({
    mutationFn: async ({
      candidate,
      source,
      requestedIntent,
    }: {
      candidate: PrescriptionDraft;
      source: string;
      requestedIntent: string;
    }) => {
      assertIntent(requestedIntent);
      const target = targetForReview();
      const decoded = Schema.decodeUnknownResult(createPrescriptionInputSchema)(
        prescriptionInput(candidate),
      );
      if (decoded._tag === "Failure")
        throw new Error(
          formatUserError(decoded.failure, "Confira os campos obrigatórios da receita."),
        );
      const input = decoded.success;
      const scope = await draft.scopeForReview(source);
      assertIntent(requestedIntent);
      const identityCheck = reviewIdentityCheck(options, subject);
      const result = await hub.documents.prepareDocumentReview({
        ...(data?.reuseSource && { reuseSource: data.reuseSource }),
        target,
        editorScope: scope,
        mode: options.mode,
        content: {
          kind: "prescription",
          purpose: { kind: "prescription" },
          medications: input.medications,
          notes: input.notes,
          outsideEncounterReason: input.outsideEncounterReason,
        },
        ...(identityCheck && { identityCheck }),
        ...reviewLayoutRequest(options),
      });
      if (
        stableJsonStringify(result.snapshot.reuseSource ?? null) !==
        stableJsonStringify(data?.reuseSource ?? null)
      )
        throw new Error("A origem da receita mudou.");
      assertPreparedRxReview(result, {
        subject,
        identityCheck,
        editorScope: scope,
        target,
        mode: options.mode,
        layout: options.layout,
      });
      assertIntent(requestedIntent);
      draft.assertPreparedReview(source, scope);
      if (stableJsonStringify(targetForReview()) !== stableJsonStringify(target))
        throw new Error("A revisão do documento mudou.");
      return {
        result,
        source,
        intent: requestedIntent,
        requestId: hub.newRequestId(),
        warnings: [
          ...new Set(
            result.issues.filter((item) => item.severity === "warning").map((item) => item.message),
          ),
        ],
        amendmentReason: options.amendmentReason.trim(),
      };
    },
    onSuccess: (result) => {
      if (liveIntent.current === result.intent) {
        setReview(result);
        setReason("");
        setAck(false);
      }
    },
  });
  const issue = useMutation({
    mutationFn: async (reviewed: NonNullable<typeof review>) => {
      assertIntent(reviewed.intent);
      draft.assertPreparedReview(reviewed.source, reviewed.result.snapshot.editorScope);
      if (reviewed.result.status !== "reviewable") throw new Error("Emissão bloqueada.");
      if (reviewed.warnings.length && (!ack || reason.trim().length < 5))
        throw new Error("Confirme os alertas e a decisão clínica.");
      if (
        stableJsonStringify(targetForReview()) !==
        stableJsonStringify(reviewed.result.snapshot.target)
      )
        throw new Error("A revisão mudou.");
      const command = exactRxConfirmCommand(
        confirmation.current,
        reviewed.result,
        reviewed.requestId,
        true,
        reason,
        reviewed.amendmentReason,
      );
      confirmation.current = command;
      const result = await hub.documents.confirmDocumentReview(command);
      assertConfirmedRxReview(result, reviewed.result);
      draft.consumed(reviewed.source);
    },
    onSuccess: async () => {
      success.show(editing ? "Alteração da receita salva" : "Receita emitida");
      setReview(undefined);
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const scope = JSON.stringify([
    hub.http.accessEpoch(),
    patient.id,
    encounter?.id ?? null,
    form?.requestId,
    legacyMedicationDraftLineage(data),
  ]);
  const ticket = referenceTicket(scope, selection, form?.medications ?? []);
  const refs = useQuery({
    queryKey: ["medication-reference", ticket],
    enabled: canWrite && !currentReview && ticket !== null,
    queryFn: async ({ signal }) => {
      if (!ticket) throw new Error("Selecione um medicamento.");
      return { ticket, result: await hub.records.searchMedicationReferences(ticket.term, signal) };
    },
    gcTime: 15_000,
  });
  const applyReference = (
    reference: { name: string } & CatalogSelection,
    reviewed: ReferenceTicket,
  ) => {
    const currentSelection = selectionRef.current;
    if (
      !sameReferenceTicket(reviewed, ticket) ||
      currentSelection.rowId !== reviewed.rowId ||
      currentSelection.generation !== reviewed.generation
    )
      return;
    invalidateSearch();
    change((current) => ({
      ...current,
      medications: applyMedicationReference(
        current.medications,
        scope,
        currentSelection,
        reviewed,
        reference,
      ),
    }));
  };
  const busy = !draft.ready || stale || preview.isPending || issue.isPending;
  return (
    <Section title="Receitas">
      {draft.notice}
      {rowEditNotice && <Message error>{rowEditNotice}</Message>}
      {stale && (
        <Message error>
          O documento ou o contexto mudou. Este rascunho não pode ser emitido.
        </Message>
      )}
      <Message muted>{prescriptionDispensationNotice}</Message>
      <RxLibrary hub={hub} patient={patient} encounter={encounter} canWrite={canWrite} />
      <FeedbackSlot success={success.notice} />
      {records.isPending && <Skeleton format="list" rows={2} />}
      {records.error && <Message error>{records.error.message}</Message>}
      {records.isSuccess && records.data.prescriptions.length === 0 && (
        <Message muted>Nenhuma receita registrada.</Message>
      )}
      {records.data?.prescriptions.map((item) => (
        <Section key={item.id}>
          <Message muted>Receita de {formatDateTime(item.createdAt)}</Message>
          <Message>{item.medications.map((med) => med.medicationName).join(", ")}</Message>
          <Action
            label="Abrir documento e opções de entrega da receita"
            secondary
            onPress={() => open({ name: "print", kind: "prescription", id: item.id })}
          />
          {canWrite && draft.ready && !form && item.sourceHead && (
            <Action
              label="Renovar a partir desta receita"
              secondary
              onPress={() => start(item, true)}
            />
          )}
          {canWrite && draft.ready && !form && (
            <Action label="Editar com revisão" secondary onPress={() => start(item)} />
          )}
        </Section>
      ))}
      {canWrite && draft.ready && !form && (
        <Action label="Nova receita" onPress={() => start()} disabled={!safety.isSuccess} />
      )}
      {canWrite && safety.error && (
        <>
          <Message error>Não foi possível verificar a segurança clínica.</Message>
          <Action
            label="Recarregar segurança clínica"
            onPress={() => {
              void safety.refetch();
            }}
          />
        </>
      )}
      {form && !currentReview && (
        <>
          {form.medications.map((medication, index) => (
            <Section key={medication.draftId} title={`Medicamento ${index + 1}`}>
              {medicationFields.map(([field, label]) => (
                <Field
                  key={field}
                  label={label}
                  value={medication[field]}
                  editable={!busy}
                  onFocus={() => focusMedication(medication.draftId)}
                  onChangeText={(value) => {
                    if (field === "medicationName") invalidateSearch();
                    change((current) => ({
                      ...current,
                      medications: editMedicationRows(current.medications, {
                        kind: "patch",
                        id: medication.draftId,
                        patch: { [field]: value },
                      }),
                    }));
                  }}
                />
              ))}
              {form.medications.length > 1 && (
                <Action
                  label="Remover medicamento"
                  secondary
                  disabled={busy}
                  onPress={() => {
                    if (selectionRef.current.rowId === medication.draftId) resetSelection();
                    change((current) => ({
                      ...current,
                      medications: editMedicationRows(current.medications, {
                        kind: "remove",
                        id: medication.draftId,
                      }),
                    }));
                  }}
                />
              )}
              {medication.catalogSelection && (
                <>
                  <Message muted>
                    Apresentação selecionada no catálogo. Revise a via e os demais campos.
                  </Message>
                  <Action
                    label="Usar nome manual sem apresentação"
                    secondary
                    disabled={busy}
                    onPress={() =>
                      change((current) => ({
                        ...current,
                        medications: editMedicationRows(current.medications, {
                          kind: "clear-catalog",
                          id: medication.draftId,
                        }),
                      }))
                    }
                  />
                </>
              )}
              {ticket?.rowId === medication.draftId &&
                refs.data &&
                sameReferenceTicket(ticket, refs.data.ticket) &&
                refs.data.result.items.map((reference) => (
                  <Action
                    key={reference.name}
                    label={reference.name}
                    secondary
                    disabled={busy}
                    onPress={() => applyReference(reference, refs.data.ticket)}
                  />
                ))}
            </Section>
          ))}
          <Action
            label="Adicionar medicamento"
            secondary
            disabled={busy}
            onPress={() => {
              const row = withMedicationId(emptyMedication, hub.newRequestId());
              change((current) => ({
                ...current,
                medications: editMedicationRows(current.medications, { kind: "append", row }),
              }));
              focusMedication(row.draftId);
            }}
          />
          <Field
            label="Observações"
            multiline
            value={form.notes}
            editable={!busy}
            onChangeText={(notes) => change((current) => ({ ...current, notes }))}
          />
          {!form.consultationId && (
            <Field
              label="Motivo fora de atendimento"
              multiline
              value={form.outsideEncounterReason ?? ""}
              editable={!editing && !busy}
              onChangeText={(outsideEncounterReason) =>
                change((current) => ({ ...current, outsideEncounterReason }))
              }
            />
          )}
          <DocumentReviewOptions
            hub={hub}
            options={options}
            subject={subject}
            onChange={setOptions}
            amendment={!!editing}
            disabled={busy}
          />
          {optionsError && <Message>{optionsError}</Message>}
          <Action
            label={preview.isPending ? "Preparando revisão…" : "Revisar receita"}
            loading={preview.isPending}
            disabled={
              busy ||
              Boolean(optionsError) ||
              (!!editing && options.amendmentReason.trim().length < 5) ||
              !safety.isSuccess ||
              (!form.consultationId && (form.outsideEncounterReason?.trim().length ?? 0) < 5)
            }
            onPress={() =>
              preview.mutate({ candidate: form, source: draft.token, requestedIntent: intent })
            }
          />
          <Action
            label={
              confirmDiscard ? "Confirmar descarte do rascunho" : "Descartar rascunho da receita"
            }
            secondary
            disabled={preview.isPending || issue.isPending}
            onPress={() => {
              if (!confirmDiscard) {
                setConfirmDiscard(true);
                return;
              }
              setConfirmDiscard(false);
              resetSelection();
              void draft.clear().catch(() => undefined);
            }}
          />
          {preview.error && <Message error>{preview.error.message}</Message>}
        </>
      )}
      {currentReview && (
        <EmissionReviewStep
          review={currentReview.result}
          warnings={currentReview.result.status === "reviewable" ? currentReview.warnings : []}
          ack={ack}
          onAck={setAck}
          reason={reason}
          onReason={setReason}
          reasonLabel="Justificativa clínica após revisar os alertas"
          confirmLabel={
            currentReview.result.status !== "reviewable"
              ? null
              : issue.isPending
                ? editing
                  ? "Salvando alteração…"
                  : "Emitindo receita…"
                : editing
                  ? "Confirmar alteração"
                  : "Confirmar emissão"
          }
          confirmDisabled={busy || !safety.isSuccess}
          pending={preview.isPending || issue.isPending}
          error={issue.error ? issue.error.message : null}
          onConfirm={() => issue.mutate(currentReview)}
          onBack={() => {
            setReview(undefined);
            setReason("");
            setAck(false);
          }}
        />
      )}
    </Section>
  );
}

export function ExamsPanel(props: PatientPanelProps) {
  const { hub, patient, encounter, canWrite, open } = props;
  const queries = useQueryClient();
  const key = ["chart", patient.id, "exams"];
  const list = useQuery({
    queryKey: key,
    queryFn: () => hub.documents.listExamRequests(patient.id),
  });
  const library = useQuery({
    queryKey: ["library", "exam-templates", hub.http.accessEpoch()],
    queryFn: () =>
      hub.request(
        "/api/library/templates",
        Schema.Struct({ templates: Schema.Array(documentTemplateSchema) }),
      ),
    enabled: canWrite,
  });
  const draft = usePrivateForm(props, "examRequest", examDraftFields);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const data = draft.value;
  const editing = data?.editingId
    ? list.data?.examRequests.find((r) => r.id === data.editingId)
    : null;
  const stale =
    !!data &&
    (data.editingId
      ? !editing ||
        editing.updatedAt !== data.editingUpdatedAt ||
        !data.editingSourceHead ||
        editing.sourceHead !== data.editingSourceHead
      : data.recordConsultationId !== (encounter?.id ?? null));
  const exams = data?.exams ?? "";
  const indication = data?.clinicalIndication ?? "";
  const notes = data?.notes ?? "";
  const outsideReason = data?.outsideEncounterReason ?? "";
  const change = (fields: Partial<typeof examDraftFields.Type>) => {
    draft.updateCurrent((current) => (current ? { ...current, ...fields } : null));
  };
  const [options, setOptions] = useState(initialReviewOptions);
  const purpose = data?.purpose ?? emptyExamRequestPurpose;
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const start = (record: ExamRequest | null, duplicate = false) => {
    if (duplicate && (!record?.sourceHead || record.patientId !== patient.id)) return;
    const edit = !duplicate ? record : null;
    draft.edit({
      requestId: hub.newRequestId(),
      ...(duplicate &&
        record?.sourceHead && {
          reuseSource: {
            kind: "examRequest" as const,
            sourceId: record.id,
            sourceHead: record.sourceHead,
          },
        }),
      recordConsultationId: edit ? edit.consultationId : (encounter?.id ?? null),
      exams: record?.requestedExams.join(", ") ?? "",
      clinicalIndication: edit?.clinicalIndication ?? "",
      notes: edit?.notes ?? "",
      outsideEncounterReason: edit?.outsideEncounterReason ?? "",
      editingId: edit?.id ?? null,
      editingUpdatedAt: edit?.updatedAt ?? null,
      editingSourceHead: edit?.sourceHead ?? null,
      purpose: emptyExamRequestPurpose,
    });
    setOptions(initialReviewOptions());
  };
  const target: DocumentTarget | null = data?.editingId
    ? data.editingUpdatedAt && data.editingSourceHead
      ? {
          operation: "amend",
          id: data.editingId,
          expectedUpdatedAt: data.editingUpdatedAt,
          expectedSourceHead: data.editingSourceHead,
        }
      : null
    : { operation: "create" };
  const content: ExamRequestDocumentContent | null = data
    ? {
        kind: "examRequest",
        purpose,
        requestedExams: exams
          .split(/[,\n]/u)
          .map((line) => line.trim())
          .filter(Boolean),
        clinicalIndication: indication,
        notes,
        outsideEncounterReason: editing
          ? editing.outsideEncounterReason
          : outsideReason.trim() || null,
      }
    : null;
  const verifyTarget = () => {
    if (stale) throw new Error("O documento mudou.");
    if (data?.editingId) {
      const latest = queries.getQueryState<NonNullable<typeof list.data>>(key);
      const record =
        latest?.status === "success" && !latest.isInvalidated
          ? latest.data?.examRequests.find((item) => item.id === data.editingId)
          : undefined;
      if (
        !record ||
        record.patientId !== patient.id ||
        record.updatedAt !== data.editingUpdatedAt ||
        record.sourceHead !== data.editingSourceHead
      )
        throw new Error("A revisão da solicitação mudou.");
    }
  };
  const review = usePurposeReview({
    props,
    draft,
    ...(data?.reuseSource && { reuseSource: data.reuseSource }),
    target,
    content,
    options,
    verifyTarget,
    onSaved: async () => {
      setOptions(initialReviewOptions());
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const optionsError = reviewOptionsError(options, subject);
  const editable = draft.ready && !stale && !review.pending;
  const changeText = (patch: Partial<typeof examDraftFields.Type>) =>
    draft.updateCurrent((current) =>
      current
        ? {
            ...current,
            ...patch,
            purpose: {
              ...(current.purpose ?? emptyExamRequestPurpose),
              minimumNecessaryConfirmed: false,
            },
          }
        : null,
    );
  return (
    <>
      {!list.isPending && (
        <ExamTrackingPanel key={patient.id} {...props} orders={list.data?.examRequests ?? []} />
      )}
      <Section title="Solicitações de exames">
        {draft.notice}
        {stale && <Message error>O documento ou o contexto mudou. Revise a versão atual.</Message>}
        {list.isPending && <Skeleton format="list" rows={2} />}
        {list.error && <Message error>{list.error.message}</Message>}
        {list.isSuccess && list.data.examRequests.length === 0 && (
          <Message muted>Nenhuma solicitação de exames registrada.</Message>
        )}
        {list.data?.examRequests.map((item) => (
          <Section key={item.id}>
            <Message muted>Solicitação de {formatDateTime(item.createdAt)}</Message>
            <Message>{item.requestedExams.join(", ")}</Message>
            <Message>{item.clinicalIndication}</Message>
            <Action
              label="Abrir documento e opções de entrega da solicitação de exames"
              secondary
              onPress={() => open({ name: "print", kind: "examRequest", id: item.id })}
            />
            {canWrite && draft.ready && !data && item.sourceHead && (
              <Action
                label="Reutilizar exames desta solicitação"
                secondary
                onPress={() => start(item, true)}
              />
            )}
            {canWrite && draft.ready && !data && (
              <Action label="Editar com revisão" secondary onPress={() => start(item)} />
            )}
          </Section>
        ))}
        {canWrite && draft.ready && !data && (
          <>
            <Action label="Solicitar exames" onPress={() => start(null)} />
          </>
        )}
        {data && review.step}
        {data && !review.active && (
          <>
            {library.error && (
              <Message error>Não foi possível carregar os modelos de exames.</Message>
            )}
            {library.data?.templates.flatMap((t) => {
              const preset = t.workflow;
              return preset?.kind === "exam_request" && !t.purposeTemplate
                ? [
                    <Action
                      key={t.id}
                      secondary
                      disabled={!editable}
                      label={t.title + " · " + preset.examNames.join(", ")}
                      onPress={() =>
                        changeText({
                          exams: [
                            ...new Set([
                              ...exams
                                .split(",")
                                .map((n) => n.trim())
                                .filter(Boolean),
                              ...preset.examNames,
                            ]),
                          ].join(", "),
                        })
                      }
                    />,
                  ]
                : [];
            })}
            <Field
              label="Exames, separados por vírgula ou por linha"
              multiline
              value={exams}
              editable={editable}
              onChangeText={(value) => changeText({ exams: value.replace(/\n/gu, ", ") })}
            />
            <Field
              label="Indicação clínica"
              multiline
              value={indication}
              editable={editable}
              onChangeText={(clinicalIndication) => changeText({ clinicalIndication })}
            />
            <Field
              label="Observações"
              multiline
              value={notes}
              editable={editable}
              onChangeText={(value) => changeText({ notes: value })}
            />
            <DiagnosisDisclosureFields
              value={purpose.diagnosisDisclosure}
              disabled={!editable}
              onChange={(diagnosisDisclosure) =>
                change({
                  purpose: { ...purpose, diagnosisDisclosure, minimumNecessaryConfirmed: false },
                })
              }
            />
            <MinimumNecessary
              value={purpose.minimumNecessaryConfirmed}
              disabled={!editable}
              onChange={(minimumNecessaryConfirmed) =>
                change({ purpose: { ...purpose, minimumNecessaryConfirmed } })
              }
            />
            <DocumentReviewOptions
              hub={hub}
              options={options}
              subject={subject}
              onChange={setOptions}
              amendment={!!editing}
              disabled={!editable}
            />
            {!editing && !encounter && (
              <Field
                label="Motivo fora de atendimento"
                value={outsideReason}
                editable={editable}
                onChangeText={(outsideEncounterReason) => change({ outsideEncounterReason })}
              />
            )}
            {optionsError && <Message error>{optionsError}</Message>}
            {review.error && <Message error>{review.error}</Message>}
            <Action
              label={review.pending ? "Preparando revisão…" : "Revisar solicitação"}
              loading={review.pending}
              disabled={
                !editable ||
                !target ||
                !!optionsError ||
                !exams.trim() ||
                !indication.trim() ||
                (!editing && !encounter && outsideReason.trim().length < 5)
              }
              onPress={review.prepare}
            />
            <Action
              label={
                confirmDiscard
                  ? "Confirmar descarte do rascunho"
                  : "Descartar rascunho da solicitação"
              }
              secondary
              disabled={review.pending}
              onPress={() => {
                if (!confirmDiscard) {
                  setConfirmDiscard(true);
                  return;
                }
                setConfirmDiscard(false);
                void draft.clear().catch(() => undefined);
              }}
            />
          </>
        )}
      </Section>
    </>
  );
}

export function CertificatesPanel(props: PatientPanelProps) {
  const { hub, patient, encounter, canWrite, open } = props;
  const queries = useQueryClient();
  const key = ["chart", patient.id, "certificates"];
  const list = useQuery({
    queryKey: key,
    queryFn: () => hub.documents.listCertificates(patient.id),
  });
  const draft = usePrivateForm(props, "medicalCertificate", certificateDraftFields);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const data = draft.value;
  const editing = data?.editingId
    ? list.data?.medicalCertificates.find((r) => r.id === data.editingId)
    : null;
  const stale =
    !!data &&
    (data.form.patientId !== patient.id ||
      (data.editingId
        ? !editing ||
          editing.updatedAt !== data.editingUpdatedAt ||
          !data.editingSourceHead ||
          editing.sourceHead !== data.editingSourceHead
        : data.form.consultationId !== (encounter?.id ?? null)));
  const purpose: CertificatePurpose = data?.form.purpose ?? { kind: "internal_legacy" };
  const text = data?.form.body ?? "";
  const days =
    data?.form.daysText ??
    (purpose.kind === "medical_leave" || purpose.kind === "accompaniment"
      ? purpose.durationDays?.toString()
      : undefined) ??
    "";
  const reason = data?.form.outsideEncounterReason ?? "";
  const change = (fields: Partial<typeof certificateDraftFields.Type.form>) =>
    draft.updateCurrent((current) =>
      current ? { ...current, form: { ...current.form, ...fields } } : null,
    );
  const [options, setOptions] = useState(initialReviewOptions);
  const subject = {
    name: patient.fullName,
    cpf: patient.documentId,
    sourceHead: patient.revision.head,
  };
  const start = (item: MedicalCertificate | null) => {
    draft.edit({
      editingId: item?.id ?? null,
      editingUpdatedAt: item?.updatedAt ?? null,
      editingSourceHead: item?.sourceHead ?? null,
      form: {
        requestId: hub.newRequestId(),
        patientId: patient.id,
        consultationId: item ? item.consultationId : (encounter?.id ?? null),
        outsideEncounterReason: item?.outsideEncounterReason ?? null,
        certificateType: item?.certificateType ?? "attendance",
        purpose: item
          ? item.purpose
            ? renewCertificatePurpose(item.purpose)
            : { kind: "internal_legacy" }
          : emptyCertificatePurpose("attendance"),
        body: item?.body ?? "",
        startDate: item?.startDate ?? null,
        durationDays: item?.durationDays ?? null,
      },
    });
    setOptions(initialReviewOptions());
  };
  const target: DocumentTarget | null = data?.editingId
    ? data.editingUpdatedAt && data.editingSourceHead
      ? {
          operation: "amend",
          id: data.editingId,
          expectedUpdatedAt: data.editingUpdatedAt,
          expectedSourceHead: data.editingSourceHead,
        }
      : null
    : { operation: "create" };
  const content: CertificateDocumentContent | null = data
    ? {
        kind: "medicalCertificate",
        purpose,
        certificateType: data.form.certificateType,
        body: purpose.kind === "internal_legacy" ? text : "",
        startDate: null,
        durationDays: null,
        outsideEncounterReason: editing ? editing.outsideEncounterReason : reason.trim() || null,
      }
    : null;
  const verifyTarget = () => {
    if (stale) throw new Error("O documento mudou.");
    if (data?.editingId) {
      const latest = queries.getQueryState<NonNullable<typeof list.data>>(key);
      const record =
        latest?.status === "success" && !latest.isInvalidated
          ? latest.data?.medicalCertificates.find((item) => item.id === data.editingId)
          : undefined;
      if (
        !record ||
        record.patientId !== patient.id ||
        record.updatedAt !== data.editingUpdatedAt ||
        record.sourceHead !== data.editingSourceHead
      )
        throw new Error("A revisão do atestado mudou.");
    }
  };
  const review = usePurposeReview({
    props,
    draft,
    target,
    content,
    options,
    needsCompanion: purpose.kind === "accompaniment",
    verifyTarget,
    onSaved: async () => {
      setOptions(initialReviewOptions());
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const optionsError = reviewOptionsError(options, subject, purpose.kind === "accompaniment");
  const editable = draft.ready && !stale && !review.pending;
  const onDays = (value: string) =>
    draft.updateCurrent((current) => {
      const prior = current?.form.purpose;
      if (!current || !prior || (prior.kind !== "medical_leave" && prior.kind !== "accompaniment"))
        return null;
      const parsed = Number(value);
      return {
        ...current,
        form: {
          ...current.form,
          daysText: value,
          purpose: {
            ...prior,
            durationDays:
              /^\d+$/u.test(value) && Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 3650
                ? parsed
                : null,
          },
        },
      };
    });
  return (
    <Section title="Atestados">
      {draft.notice}
      {stale && <Message error>O documento ou o contexto mudou. Revise a versão atual.</Message>}
      {list.isPending && <Skeleton format="list" rows={2} />}
      {list.error && <Message error>{list.error.message}</Message>}
      {list.isSuccess && list.data.medicalCertificates.length === 0 && (
        <Message muted>Nenhum atestado registrado.</Message>
      )}
      {list.data?.medicalCertificates.map((item) => (
        <Fragment key={item.id}>
          <Message>{item.body}</Message>
          <Action
            label="Abrir documento e opções de entrega do atestado"
            secondary
            onPress={() => open({ name: "print", kind: "certificate", id: item.id })}
          />
          {canWrite && draft.ready && !data && (
            <Action label="Editar com revisão" secondary onPress={() => start(item)} />
          )}
        </Fragment>
      ))}
      {canWrite && draft.ready && !data && (
        <Action label="Novo atestado" onPress={() => start(null)} />
      )}
      {data && review.step}
      {data && !review.active && (
        <>
          {purpose.kind !== "internal_legacy" && (
            <Choices
              label="Tipo de atestado"
              variant="segmented"
              disabled={!editable || !!editing}
              values={certificateTypes}
              value={purpose.kind}
              change={(value) => {
                change({
                  certificateType: value,
                  purpose: emptyCertificatePurpose(value),
                  body: "",
                  startDate: null,
                  durationDays: null,
                  daysText: "",
                });
                setOptions(initialReviewOptions());
              }}
            />
          )}
          <CertificatePurposeFields
            purpose={purpose}
            onChange={(value) => change({ purpose: value })}
            daysText={days}
            onDays={onDays}
            disabled={!editable}
          />
          {purpose.kind === "internal_legacy" && (
            <Field
              label="Texto do registro interno"
              multiline
              value={text}
              editable={editable}
              onChangeText={(body) => change({ body })}
            />
          )}
          <DocumentReviewOptions
            hub={hub}
            options={options}
            subject={subject}
            onChange={setOptions}
            needsCompanion={purpose.kind === "accompaniment"}
            amendment={!!editing}
            disabled={!editable}
          />
          {!encounter && !editing && (
            <Field
              label="Motivo fora de atendimento"
              value={reason}
              editable={editable}
              onChangeText={(outsideEncounterReason) => change({ outsideEncounterReason })}
            />
          )}
          {optionsError && <Message error>{optionsError}</Message>}
          {review.error && <Message error>{review.error}</Message>}
          <Action
            label={review.pending ? "Preparando revisão…" : "Revisar atestado"}
            loading={review.pending}
            disabled={
              !editable ||
              !target ||
              !!optionsError ||
              (!editing && !encounter && reason.trim().length < 5) ||
              certificatePurposeIncomplete(purpose) ||
              (purpose.kind === "internal_legacy" && !text.trim())
            }
            onPress={review.prepare}
          />
          <Action
            label={
              confirmDiscard ? "Confirmar descarte do rascunho" : "Descartar rascunho do atestado"
            }
            secondary
            disabled={review.pending}
            onPress={() => {
              if (!confirmDiscard) {
                setConfirmDiscard(true);
                return;
              }
              setConfirmDiscard(false);
              void draft.clear().catch(() => undefined);
            }}
          />
        </>
      )}
    </Section>
  );
}
